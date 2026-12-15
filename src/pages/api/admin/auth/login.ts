import type { APIRoute } from 'astro';
import { countRecentFailures, recordFailedAttempt } from '../../../../lib/admin/audit.server';
import { isAdminAccount } from '../../../../lib/admin/gateway.server';
import { adminLoginSchema, attemptPasswordLogin, LOGIN_MESSAGES, sleep } from '../../../../lib/admin/login';
import { checkAdminTurnstile, guardAdminForm } from '../../../../lib/admin/request-guard';
import { formError, formSuccess } from '../../../../lib/security/guard';
import { createAdminSessionClient } from '../../../../lib/supabase/admin-session';

/**
 * POST /api/admin/auth/login ขั้นที่ 1 ของการล็อกอินหลังบ้าน: อีเมล + รหัสผ่าน
 *
 * guardAdminForm (POST, Origin, ADMIN_LIMITER, ขนาด, zod) → Turnstile
 *   → ผิดซ้ำจาก IP เดิม: หน่วงเวลาเพิ่มขึ้น / ครบ 10 ครั้งใน 15 นาที = ล็อก (src/lib/admin/login.ts)
 *   → signInWithPassword (ได้ session aal1 ใน cookie HttpOnly/Secure/SameSite=Lax)
 *   → ไม่อยู่ในตาราง admins = ลบ session ทิ้ง ตอบเหมือนรหัสผิด
 *   → พาไปหน้าตั้งค่า/ใส่รหัส 6 หลัก (ยังเข้าหลังบ้านไม่ได้จนกว่าจะผ่าน aal2)
 *
 * ข้อความผิดพลาดเหมือนกันทุกกรณี "อีเมลหรือรหัสผ่านไม่ถูกต้อง"
 * ล้มเหลวบันทึกลง audit_log ด้วย service client (ดูเหตุผลใน audit.server.ts)
 * ล็อกอินสำเร็จจะบันทึกตอนผ่านรหัส 6 หลัก (api/admin/auth/mfa.ts) เพราะนั่นคือล็อกอินครบจริง
 */
export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  const guarded = await guardAdminForm(request, adminLoginSchema);
  if (!guarded.ok) return guarded.response;

  const blocked = await checkAdminTurnstile(request, guarded.fields, guarded.ip);
  if (blocked) return blocked;

  const supabase = createAdminSessionClient({ request, cookies });

  try {
    const result = await attemptPasswordLogin(
      { email: guarded.data.email, password: guarded.data.password, ipHash: guarded.ipHash },
      {
        countRecentFailures,
        recordFailure: recordFailedAttempt,
        sleep,
        async signIn(email, password) {
          const { data, error } = await supabase.auth.signInWithPassword({ email, password });
          if (!error) return data.user?.id ?? null;
          // 4xx = อีเมล/รหัสผิด, ยังไม่ยืนยันอีเมล, Supabase จำกัดจำนวนครั้ง → นับเป็นล็อกอินไม่ผ่าน
          // อื่นๆ (5xx, เน็ตล่ม) → ระบบขัดข้อง
          if (typeof error.status === 'number' && error.status >= 400 && error.status < 500) return null;
          throw new Error(`signInWithPassword failed: ${error.status ?? '-'} ${error.code ?? error.message}`);
        },
        isAdminAccount,
        async hasVerifiedTotp() {
          const { data, error } = await supabase.auth.mfa.listFactors();
          if (error) throw new Error(`listFactors failed: ${error.message}`);
          return (data?.totp ?? []).length > 0;
        },
        async signOut() {
          await supabase.auth.signOut({ scope: 'local' });
        },
      },
    );

    if (!result.ok) {
      if (result.kind === 'locked') {
        return formError(429, LOGIN_MESSAGES.locked, undefined, { 'Retry-After': '900' });
      }
      return formError(401, LOGIN_MESSAGES.invalid);
    }
    return formSuccess('รหัสผ่านถูกต้อง ต่อไปใส่รหัส 6 หลัก', { redirect: result.redirect });
  } catch (error) {
    console.error('[admin/login]', error instanceof Error ? error.message : error);
    // ขัดข้องกลางทาง: ไม่ปล่อย session ครึ่งๆ กลางๆ ไว้
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    return formError(503, LOGIN_MESSAGES.unavailable);
  }
};
