import type { APIRoute } from 'astro';
import {
  countRecentFailures,
  recordAdminAction,
  recordFailedAttempt,
} from '../../../../lib/admin/audit.server';
import { resolveAdminAccess } from '../../../../lib/admin/access';
import { createSupabaseAdminGateway } from '../../../../lib/admin/gateway.server';
import { attemptTotp, LOGIN_MESSAGES, sleep, totpCodeSchema } from '../../../../lib/admin/login';
import { guardAdminForm } from '../../../../lib/admin/request-guard';
import { formError, formSuccess } from '../../../../lib/security/guard';
import { createAdminSessionClient } from '../../../../lib/supabase/admin-session';

/**
 * POST /api/admin/auth/mfa ขั้นที่ 2: ยืนยันรหัส 6 หลักจากแอป (ใช้ทั้งตอนตั้งค่าครั้งแรกและตอนล็อกอินปกติ)
 *
 * - ต้องผ่านรหัสผ่านแล้ว (session aal1) อยู่ในตาราง admins และล็อกอินไม่เกิน 8 ชั่วโมง
 * - factor ที่ใช้ตรวจ หาเองจาก session ฝั่งเซิร์ฟเวอร์ ไม่รับรหัส factor จากเบราว์เซอร์
 * - ผ่าน = session กลายเป็น aal2 → บันทึก "ล็อกอินสำเร็จ" ด้วย session ของแอดมินเอง → ไปหน้า /admin
 * - ผิด = บันทึกด้วย service client + นับรวมกับรหัสผ่านผิด (หน่วงเวลา/ล็อกเหมือนกัน)
 */
export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  const guarded = await guardAdminForm(request, totpCodeSchema);
  if (!guarded.ok) return guarded.response;

  const supabase = createAdminSessionClient({ request, cookies });

  try {
    const access = await resolveAdminAccess(createSupabaseAdminGateway(supabase));
    if (access.status === 'ok') return formSuccess('เข้าสู่ระบบแล้ว', { redirect: '/admin' });
    if (access.status !== 'mfa-setup' && access.status !== 'mfa-verify') {
      if (access.status !== 'anonymous') await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      return formError(401, LOGIN_MESSAGES.sessionGone);
    }
    const firstSetup = access.status === 'mfa-setup';

    const result = await attemptTotp(
      { code: guarded.data.code, userId: access.user.id, ipHash: guarded.ipHash },
      {
        countRecentFailures,
        recordFailure: recordFailedAttempt,
        sleep,
        async findFactorId() {
          const { data, error } = await supabase.auth.mfa.listFactors();
          if (error) throw new Error(`listFactors failed: ${error.message}`);
          const verified = data?.totp?.[0];
          if (verified) return verified.id;
          // ตั้งค่าครั้งแรก: ใช้ factor ที่เพิ่งสร้างในหน้า /admin/mfa/setup (อันล่าสุด)
          const pending = (data?.all ?? [])
            .filter((f) => f.factor_type === 'totp' && f.status === 'unverified')
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
          return pending[0]?.id ?? null;
        },
        async verify(factorId, code) {
          const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
          if (!error) return true;
          if (typeof error.status === 'number' && error.status >= 400 && error.status < 500) return false;
          throw new Error(`challengeAndVerify failed: ${error.status ?? '-'} ${error.code ?? error.message}`);
        },
      },
    );

    if (!result.ok) {
      if (result.kind === 'locked') {
        return formError(429, LOGIN_MESSAGES.locked, undefined, { 'Retry-After': '900' });
      }
      if (result.kind === 'no-factor') return formError(409, LOGIN_MESSAGES.noFactor);
      return formError(401, LOGIN_MESSAGES.invalidCode, { code: LOGIN_MESSAGES.invalidCode });
    }

    // ตอนนี้ session เป็น aal2 แล้ว บันทึกด้วยสิทธิ์ของแอดมินเอง (RLS: บันทึกได้เฉพาะในชื่อตัวเอง)
    // บันทึกไม่ได้ = ไม่ให้เข้า (ทุกการเข้าหลังบ้านต้องมีประวัติ)
    try {
      await recordAdminAction(supabase, 'admin.login.success', {
        ip_hash: guarded.ipHash,
        first_mfa_setup: firstSetup,
      });
    } catch (error) {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      throw error;
    }
    return formSuccess('เข้าสู่ระบบแล้ว', { redirect: result.redirect });
  } catch (error) {
    console.error('[admin/mfa]', error instanceof Error ? error.message : error);
    return formError(503, LOGIN_MESSAGES.unavailable);
  }
};
