/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (ใช้ service_role ในบางฟังก์ชัน)
 * ============================================================================
 *
 * ตัวเชื่อม AdminAuthGateway (src/lib/admin/access.ts) กับ Supabase จริง
 * - ทุกอย่างใช้ session ของแอดมินเอง ยกเว้น isAdminAccount() ที่ต้องใช้ service_role (เหตุผลอยู่ที่ฟังก์ชัน)
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceSupabase } from '../supabase/service.server';
import type { AdminAuthGateway, AdminUser, AmrList } from './access';

/**
 * อยู่ในตาราง admins หรือไม่
 *
 * ทำไมต้องใช้ service_role: ตอนนี้ผู้ใช้เพิ่งผ่านรหัสผ่าน (aal1) RLS ของตาราง admins ยอมเฉพาะ is_admin()
 * ซึ่งต้องเป็น aal2 ผู้ใช้จึงอ่านตารางนี้เองไม่ได้ แต่เราต้องรู้ก่อนว่าเป็นแอดมินไหม
 * เพื่อไม่ให้คนนอกเข้าถึงหน้าตั้งรหัส 6 หลัก ใช้แค่อ่านว่า "มีแถวของ user_id นี้ไหม" เท่านั้น
 * userId มาจาก getUser() ที่ Supabase Auth ยืนยันแล้ว ไม่ใช่ค่าที่ผู้ใช้ส่งมา
 */
export async function isAdminAccount(userId: string): Promise<boolean> {
  const { data, error } = await getServiceSupabase()
    .from('admins')
    .select('id')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`admins lookup failed: ${error.message}`);
  return data !== null;
}

export function createSupabaseAdminGateway(supabase: SupabaseClient): AdminAuthGateway {
  return {
    async getUser(): Promise<AdminUser | null> {
      // getUser() ถาม Supabase Auth ทุกครั้ง (ไม่เชื่อข้อมูลใน cookie อย่างเดียว)
      // session ที่ถูกออกจากระบบ/ลบผู้ใช้แล้ว จะใช้ไม่ได้ทันที
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) return null;
      return { id: data.user.id, email: data.user.email ?? '' };
    },

    async getAssurance() {
      // อ่านจาก access token เดียวกับที่ getUser() เพิ่งยืนยันกับเซิร์ฟเวอร์ (เรียกหลัง getUser เสมอ)
      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error || !data) return { level: null, amr: null };
      const level = data.currentLevel === 'aal2' ? 'aal2' : data.currentLevel === 'aal1' ? 'aal1' : null;
      return { level, amr: (data.currentAuthenticationMethods ?? null) as AmrList | null };
    },

    async hasVerifiedTotp() {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) throw new Error(`listFactors failed: ${error.message}`);
      return (data?.totp ?? []).length > 0;
    },

    async isAdmin() {
      const { data, error } = await supabase.rpc('is_admin');
      if (error) throw new Error(`is_admin failed: ${error.message}`);
      return data === true;
    },

    isAdminAccount,
  };
}
