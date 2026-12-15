/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (ใช้ service_role ผ่าน service.server.ts)
 * ============================================================================
 *
 * FreeRepository ตัวจริง: เขียนตาราง free_signups และอ่าน settings.free_template_url
 * ด้วย Supabase client สิทธิ์ service_role (ลูกค้าไม่ได้ล็อกอิน RLS จึงไม่ให้ anon อ่าน/เขียนตารางนี้)
 *
 * - ใช้ query builder ของ Supabase เท่านั้น ไม่ต่อสตริง SQL เอง (กติกาข้อ 6)
 * - อีเมลซ้ำ: upsert ตามคอลัมน์ email (unique) → อัปเดตแถวเดิม ไม่เพิ่มแถวใหม่
 * - error จากฐานข้อมูลโยนต่อเป็นข้อความภายใน (ผู้เรียกต้องจับแล้วตอบลูกค้าด้วยข้อความกลางๆ กติกาข้อ 10)
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceSupabase } from '../supabase/service.server';
import type { FreeRepository, FreeSignupRecord } from './service';

class FreeStoreError extends Error {
  constructor(where: string, error: unknown) {
    const e = (error ?? {}) as { code?: unknown; message?: unknown };
    super(`free ${where}: ${[e.code, e.message].filter((part) => typeof part === 'string').join(' ')}`);
    this.name = 'FreeStoreError';
  }
}

/** แถวที่ส่งให้ upsert (แยกออกมาให้เทสต์ตรวจได้ว่าส่งอะไรไปบ้าง) */
export function toSignupRow(signup: FreeSignupRecord): Record<string, unknown> {
  return {
    name: signup.name,
    email: signup.email,
    consent_marketing: signup.consentMarketing,
    ip_hash: signup.ipHash,
    // ติ๊กยินยอมใหม่ = สมัครรับข่าวอีกครั้ง / ไม่ติ๊ก = ไม่ส่งคอลัมน์นี้ แถวเดิมจึงคงค่าเดิมไว้
    ...(signup.consentMarketing ? { unsubscribed_at: null } : {}),
  };
}

export function createSupabaseFreeRepository(db: SupabaseClient = getServiceSupabase()): FreeRepository {
  return {
    async countNewSinceByIp(ipHash, since) {
      const { count, error } = await db
        .from('free_signups')
        .select('id', { count: 'exact', head: true })
        .eq('ip_hash', ipHash)
        .gte('created_at', since.toISOString());
      if (error) throw new FreeStoreError('count by ip', error);
      return count ?? 0;
    },

    async upsertSignup(signup) {
      const { error } = await db
        .from('free_signups')
        .upsert(toSignupRow(signup), { onConflict: 'email', ignoreDuplicates: false });
      if (error) throw new FreeStoreError('upsert', error);
    },

    async getFreeTemplateUrl() {
      const { data, error } = await db
        .from('settings')
        .select('value')
        .eq('key', 'free_template_url')
        .maybeSingle();
      if (error) throw new FreeStoreError('read setting', error);
      const value = (data as { value?: unknown } | null)?.value;
      return typeof value === 'string' ? value : null;
    },
  };
}

/**
 * บันทึกการยกเลิกรับข่าวสาร (หน้า /unsubscribe หลังตรวจโทเคนแล้ว)
 * อัปเดตเฉพาะแถวที่ยังไม่เคยยกเลิก กดซ้ำได้ เวลาที่ยกเลิกครั้งแรกไม่ถูกเขียนทับ
 */
export async function markUnsubscribed(
  signupId: string,
  at: Date = new Date(),
  db: SupabaseClient = getServiceSupabase(),
): Promise<void> {
  const { error } = await db
    .from('free_signups')
    .update({ unsubscribed_at: at.toISOString() })
    .eq('id', signupId)
    .is('unsubscribed_at', null);
  if (error) throw new FreeStoreError('unsubscribe', error);
}
