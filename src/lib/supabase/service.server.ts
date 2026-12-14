/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!
 *  !!! SERVER ONLY — NEVER IMPORT FROM CLIENT-SIDE CODE !!!
 *
 *  ไฟล์นี้ใช้ SUPABASE_SERVICE_ROLE_KEY ซึ่ง "ข้าม RLS ได้ทั้งหมด"
 *  ถ้าหลุดไปถึงเบราว์เซอร์ = ใครก็อ่าน/แก้/ลบข้อมูลลูกค้าและลิงก์เทมเพลตได้ทั้งหมด
 *
 *  ใช้ได้เฉพาะใน: หน้า .astro ที่ prerender = false (ในส่วน frontmatter), src/pages/api/*, middleware
 *  ห้ามใช้ใน: <script> ในไฟล์ .astro, คอมโพเนนต์ที่มี client:*, ไฟล์ที่ไม่มี .server ในชื่อแล้วถูกเบราว์เซอร์โหลด
 *
 *  ตอน build มีตัวตรวจ 2 ชั้น (integrations/server-only-guard.ts):
 *    1. ถ้าโค้ดฝั่งเบราว์เซอร์ import ไฟล์ *.server.ts → build ล้มทันที
 *    2. หลัง build ค้นไฟล์ทั้งหมดที่ส่งให้เบราว์เซอร์ ถ้าเจอ "service_role" หรือค่าคีย์ → build ล้ม
 * ============================================================================
 */
import { env } from 'cloudflare:workers';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabasePublicConfig, supabaseKeyRole } from './config';

// ชั้นป้องกันสุดท้าย: ถ้ามีอะไรหลุดมาทำงานในเบราว์เซอร์ ให้หยุดทันที
if (typeof window !== 'undefined' || !import.meta.env.SSR) {
  throw new Error('service.server.ts must never run in the browser');
}

let client: SupabaseClient | null = null;

/**
 * Supabase client สิทธิ์ service_role ใช้เฉพาะงานที่ RLS ไม่ให้ anon ทำ
 * เช่น สร้างออร์เดอร์หลังตรวจข้อมูลด้วย zod แล้ว (กติกาข้อ 4, 5)
 * ทุกครั้งที่ใช้ ต้องตรวจข้อมูลจากผู้ใช้ด้วย zod ก่อนเสมอ และห้ามส่งผลดิบกลับไปให้ลูกค้า
 */
export function getServiceSupabase(): SupabaseClient {
  if (client) return client;

  const { url } = getSupabasePublicConfig();
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();

  if (!serviceKey) {
    throw new Error('service client: SUPABASE_SERVICE_ROLE_KEY is not set');
  }
  if (supabaseKeyRole(serviceKey) !== 'service_role') {
    throw new Error('service client: SUPABASE_SERVICE_ROLE_KEY is not a service_role key');
  }

  client = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return client;
}
