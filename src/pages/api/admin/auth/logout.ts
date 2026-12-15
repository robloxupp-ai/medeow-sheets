import type { APIRoute } from 'astro';
import { recordAdminAction } from '../../../../lib/admin/audit.server';
import { ADMIN_PATHS } from '../../../../lib/admin/access';
import { ADMIN_COOKIE_OPTIONS, createAdminSessionClient } from '../../../../lib/supabase/admin-session';

/**
 * POST /api/admin/auth/logout ออกจากระบบ (ปุ่มในเมนูหลังบ้าน เป็นฟอร์มธรรมดา ไม่ต้องใช้ JavaScript)
 *
 * middleware ตรวจแล้วว่าเป็น POST และ Origin เป็นเว็บเราเอง (เว็บอื่นสั่งให้ออกจากระบบไม่ได้)
 * 1. บันทึก audit_log (ถ้ายังเป็นแอดมิน aal2 อยู่ บันทึกไม่ได้ก็ยังออกจากระบบต่อ)
 * 2. signOut: ยกเลิก session นี้ที่ Supabase (refresh token ใช้ต่อไม่ได้) และลบ cookie
 * 3. ลบ cookie sb-* ที่เหลือซ้ำอีกรอบ เผื่อ Supabase ตอบ error (เช่น session หมดอายุไปแล้ว)
 */
export const prerender = false;

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  const supabase = createAdminSessionClient({ request, cookies });

  try {
    const { data } = await supabase.auth.getUser();
    if (data.user) {
      const { data: isAdmin } = await supabase.rpc('is_admin');
      if (isAdmin === true) await recordAdminAction(supabase, 'admin.logout');
    }
  } catch (error) {
    console.error('[admin/logout] audit:', error instanceof Error ? error.message : error);
  }

  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) console.warn('[admin/logout] signOut:', error.message);

  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const name = part.split('=')[0]?.trim();
    if (name && name.startsWith('sb-')) cookies.delete(name, { ...ADMIN_COOKIE_OPTIONS });
  }

  return redirect(`${ADMIN_PATHS.login}?logged_out=1`, 303);
};
