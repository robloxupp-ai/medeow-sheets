import type { APIRoute } from 'astro';
import { guardAdminForm } from '../../../lib/admin/request-guard';
import { settingsFormSchema } from '../../../lib/admin/settings/schemas';
import { createSettingsRepository } from '../../../lib/admin/settings/repository.server';
import { saveSettings } from '../../../lib/admin/settings/service';
import { formError, formSuccess } from '../../../lib/security/guard';

/**
 * POST /api/admin/settings  บันทึกค่าตั้งค่าร้าน
 * - middleware ตรวจแล้วว่าเป็นแอดมินเต็มขั้นและ Origin เป็นเว็บเรา
 * - guardAdminForm: ADMIN_LIMITER + ขนาดคำขอ + zod (ตัวเดียวกับหน้าเว็บ) + confirm=yes
 * - เขียนด้วย session ของแอดมิน (RLS) บันทึกเฉพาะค่าที่เปลี่ยน + audit_log ค่าเก่า → ใหม่
 *   (ลิงก์ของฟรีบันทึกแค่ว่ามีการเปลี่ยน)
 */
export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') return formError(401, 'กรุณาล็อกอินใหม่อีกครั้ง');

  const guarded = await guardAdminForm(request, settingsFormSchema);
  if (!guarded.ok) return guarded.response;

  try {
    const result = await saveSettings(createSettingsRepository(admin.supabase), guarded.data);
    const query = new URLSearchParams({ saved: result.changedKeys.length > 0 ? 'yes' : 'unchanged' });
    if (result.auditFailed) query.set('audit', 'failed');
    return formSuccess(result.changedKeys.length > 0 ? 'บันทึกการตั้งค่าแล้ว' : 'ไม่มีอะไรเปลี่ยน', {
      redirect: `/admin/settings?${query.toString()}`,
    });
  } catch (error) {
    console.error('[admin/settings] save failed:', error instanceof Error ? error.message : error);
    return formError(503, 'ระบบขัดข้องชั่วคราว ยังไม่ได้บันทึก กรุณาลองใหม่อีกครั้งในอีกสักครู่');
  }
};
