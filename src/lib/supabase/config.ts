/**
 * ค่าตั้งค่าสาธารณะของ Supabase (URL + anon key) ที่ทุก client ใช้ร่วมกัน
 *
 * ค่าทั้งสองขึ้นต้นด้วย PUBLIC_ = ถูกฝังในโค้ดตอน build และคนทั่วไปเห็นได้ ไม่เป็นไร
 * เพราะทุกตารางเปิด RLS (กติกาข้อ 3) ไฟล์นี้ห้ามอ่านค่าลับใดๆ
 */

export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

/** บอกว่าคีย์เป็นของ role ไหน (รองรับคีย์แบบ JWT เดิม และ sb_publishable_/sb_secret_ แบบใหม่) */
export function supabaseKeyRole(key: string): string | null {
  if (key.startsWith('sb_secret_')) return 'service_role';
  if (key.startsWith('sb_publishable_')) return 'anon';
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const payload: unknown = JSON.parse(json);
    if (payload && typeof payload === 'object' && 'role' in payload) {
      const role = (payload as { role: unknown }).role;
      return typeof role === 'string' ? role : null;
    }
    return null;
  } catch {
    return null;
  }
}

let cached: SupabasePublicConfig | null = null;

/**
 * คืน URL + anon key ของ Supabase
 * โยน error (ข้อความภายใน ใช้ใน log เท่านั้น ห้ามแสดงลูกค้า) ถ้ายังไม่ได้ตั้งค่า
 * หรือถ้ามีคนวาง service_role key ผิดช่องลงใน PUBLIC_SUPABASE_ANON_KEY
 */
export function getSupabasePublicConfig(): SupabasePublicConfig {
  if (cached) return cached;

  const url = (import.meta.env.PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const anonKey = (import.meta.env.PUBLIC_SUPABASE_ANON_KEY ?? '').trim();

  if (!url || !anonKey) {
    throw new Error('supabase config: PUBLIC_SUPABASE_URL or PUBLIC_SUPABASE_ANON_KEY is not set');
  }
  if (!/^https?:\/\//.test(url)) {
    throw new Error('supabase config: PUBLIC_SUPABASE_URL must start with https://');
  }
  if (supabaseKeyRole(anonKey) === 'service_role') {
    throw new Error('supabase config: PUBLIC_SUPABASE_ANON_KEY contains a service_role key');
  }

  cached = { url, anonKey };
  return cached;
}
