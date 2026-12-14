/**
 * Supabase client สำหรับ "อ่านข้อมูลสาธารณะ" (สินค้า, ค่าตั้งค่าที่ is_public = true)
 *
 * ใช้ anon key = สิทธิ์เท่ากับคนทั่วไป RLS อนุญาตแค่อ่าน products (ไม่รวม draft) และ settings สาธารณะ
 * ไม่เก็บ session ไม่อ่าน cookie จึงปลอดภัยที่จะใช้ client ตัวเดียวร่วมกันทุก request
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabasePublicConfig } from './config';

let client: SupabaseClient | null = null;

/**
 * รอ Supabase ได้นานสุดเท่านี้ ถ้าฐานข้อมูลหยุดชั่วคราวหรือตอบช้า หน้าเว็บจะไม่ค้าง
 * แต่จะแสดงหน้า "ร้านปิดปรับปรุงชั่วคราว" แทน
 */
const REQUEST_TIMEOUT_MS = 8_000;

const fetchWithTimeout: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

export function getPublicSupabase(): SupabaseClient {
  if (client) return client;
  const { url, anonKey } = getSupabasePublicConfig();
  client = createClient(url, anonKey, {
    global: { fetch: fetchWithTimeout },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return client;
}
