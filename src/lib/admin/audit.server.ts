/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (ใช้ service_role ในบางฟังก์ชัน)
 * ============================================================================
 *
 * บันทึกลงตาราง audit_log (เพิ่มได้อย่างเดียว แก้/ลบไม่ได้)
 *
 * - การกระทำของแอดมินที่ผ่าน aal2 แล้ว (ล็อกอินสำเร็จ, ออกจากระบบ, งานหลังบ้านอื่นๆ)
 *   → recordAdminAction() ใช้ session ของแอดมินเอง RLS ยอมให้บันทึกได้เฉพาะในชื่อตัวเอง
 * - การล็อกอิน/ใส่รหัส 6 หลักที่ "ล้มเหลว" → recordFailedAttempt() ใช้ service_role
 *   เหตุผล: คนที่ล้มเหลวยังไม่ได้เป็นแอดมิน aal2 (หรือไม่มี session เลย) RLS จึงไม่ให้บันทึก
 * - นับครั้งที่ล้มเหลวจาก IP เดิม (ใช้หน่วงเวลา/ล็อก) → countRecentFailures() ใช้ service_role
 *   เหตุผล: ต้องอ่านก่อนรู้ว่าเป็นใคร และ Worker หลายตัวไม่มีหน่วยความจำร่วมกัน จึงนับจากฐานข้อมูล
 *
 * ห้ามบันทึกรหัสผ่าน รหัส 6 หลัก หรือ IP จริง (ใช้แฮชของ IP แทน)
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceSupabase } from '../supabase/service.server';
import { FAILED_ATTEMPT_ACTIONS, maskEmail, type FailedAttemptAction } from './login';
import type { JsonValue } from './audit-diff';

/** admin_id ของความพยายามที่ไม่รู้ว่าเป็นใคร (เช่น อีเมลไม่มีในระบบ) คอลัมน์นี้ห้ามว่าง */
export const UNKNOWN_ADMIN_ID = '00000000-0000-0000-0000-000000000000';

export interface FailedAttempt {
  action: FailedAttemptAction;
  /** ผู้ใช้ที่ Supabase ยืนยันแล้ว (ถ้ารู้) */
  userId: string | null;
  ipHash: string;
  /** สาเหตุภายใน ไว้ให้เจ้าของร้านอ่านในหน้าประวัติ (ลูกค้า/คนร้ายไม่เห็น) */
  reason: string;
  /** อีเมลที่พิมพ์มา (เก็บแบบปิดบางส่วน) */
  email?: string;
}

export async function recordFailedAttempt(attempt: FailedAttempt): Promise<void> {
  const detail: Record<string, string> = { ip_hash: attempt.ipHash, reason: attempt.reason.slice(0, 100) };
  if (attempt.email) detail.email = maskEmail(attempt.email);

  const { error } = await getServiceSupabase().from('audit_log').insert({
    admin_id: attempt.userId ?? UNKNOWN_ADMIN_ID,
    action: attempt.action,
    target_table: 'auth',
    detail,
  });
  if (error) throw new Error(`audit_log insert (failed attempt) failed: ${error.message}`);
}

/** จำนวนครั้งที่ล็อกอิน/ใส่รหัสผิดจาก IP นี้ ตั้งแต่ sinceIso */
export async function countRecentFailures(ipHash: string, sinceIso: string): Promise<number> {
  const { count, error } = await getServiceSupabase()
    .from('audit_log')
    .select('id', { count: 'exact', head: true })
    .in('action', [...FAILED_ATTEMPT_ACTIONS])
    .eq('detail->>ip_hash', ipHash)
    .gte('created_at', sinceIso);
  if (error) throw new Error(`audit_log count failed: ${error.message}`);
  return count ?? 0;
}

/**
 * บันทึกการกระทำของแอดมิน (ต้องเป็น session aal2 ของแอดมิน)
 * detail เก็บเป็น jsonb (ฐานข้อมูลจำกัด 10,000 ไบต์ ใช้ buildChanges() ใน audit-diff.ts ย่อค่าก่อน)
 */
export async function recordAdminAction(
  supabase: SupabaseClient,
  action: string,
  detail: Record<string, JsonValue> = {},
  target?: { table: string; id?: string },
): Promise<void> {
  const { error } = await supabase.from('audit_log').insert({
    action,
    detail,
    target_table: target?.table ?? null,
    target_id: target?.id ?? null,
  });
  if (error) throw new Error(`audit_log insert failed: ${error.message}`);
}
