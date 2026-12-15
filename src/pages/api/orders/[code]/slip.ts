import type { APIRoute } from 'astro';
import { formError, formSuccess, guardForm, MESSAGES } from '../../../../lib/security/guard';
import { DEFAULT_MAX_FILE_BYTES } from '../../../../lib/security/files';
import { slipUploadSchema } from '../../../../lib/orders/schemas';
import { attachSlip, MAX_SLIP_UPLOADS } from '../../../../lib/orders/service';
import { createSupabaseOrderRepository } from '../../../../lib/orders/repository.server';
import { describeStatus } from '../../../../lib/orders/format';

/**
 * POST /api/orders/[code]/slip แนบสลิป (ฟอร์มในหน้า /checkout/pay/[code])
 *
 * guardForm (ขนาดคำขอไม่เกิน 5 MB + ส่วนเผื่อของฟอร์ม) → ตรวจโทเคนลับของออร์เดอร์
 *   → ตรวจ magic bytes ต้องเป็น JPEG/PNG/WebP จริง ไม่เกิน 5 MB → ตั้งชื่อไฟล์สุ่ม
 *   → เก็บใน bucket slips (ส่วนตัว) → สถานะเป็น slip_uploaded
 *   → อัปโหลดซ้ำได้ไม่เกิน 3 ครั้งต่อออร์เดอร์
 */
export const prerender = false;

/** ไฟล์ 5 MB + ช่องอื่นในฟอร์มและส่วนหัวของ multipart */
const MAX_BODY_BYTES = DEFAULT_MAX_FILE_BYTES + 64 * 1024;

const NOT_FOUND = 'ไม่พบออร์เดอร์ หรือลิงก์ไม่ถูกต้อง กรุณาเปิดจากลิงก์หน้าชำระเงินเดิม';

export const POST: APIRoute = async ({ request, params }) => {
  const guarded = await guardForm(request, slipUploadSchema(), 'FORM_LIMITER', {
    turnstileAction: 'slip',
    maxBodyBytes: MAX_BODY_BYTES,
    successMessage: 'ได้รับสลิปแล้ว',
  });
  if (!guarded.ok) return guarded.response;

  try {
    const { token, slip, transfer_at: transferAt } = guarded.data;
    const result = await attachSlip(createSupabaseOrderRepository(), {
      code: typeof params.code === 'string' ? params.code : '',
      token,
      file: slip,
      transferAt,
    });

    if (result.ok) {
      const redirect = `/thank-you/${result.code}?t=${encodeURIComponent(token)}`;
      return formSuccess('ได้รับสลิปแล้ว กำลังไปหน้าถัดไป…', { redirect });
    }

    switch (result.reason) {
      case 'not_found':
        return formError(404, NOT_FOUND);
      case 'not_allowed':
        return formError(
          409,
          `ออร์เดอร์นี้แนบสลิปไม่ได้แล้ว (สถานะ: ${describeStatus(result.status).label}) ถ้าโอนไปแล้ว กรุณาติดต่อร้านพร้อมเลขออร์เดอร์`,
        );
      case 'limit':
        return formError(
          429,
          `แนบสลิปครบ ${MAX_SLIP_UPLOADS} ครั้งแล้ว ถ้าต้องการแก้ไข กรุณาติดต่อร้านพร้อมเลขออร์เดอร์`,
        );
      case 'conflict':
        return formError(409, 'มีการส่งสลิปซ้อนกัน กรุณารีเฟรชหน้าแล้วดูสถานะอีกครั้ง');
      case 'field':
        return formError(400, MESSAGES.invalid, { [result.field]: result.message });
    }
  } catch (error) {
    console.error('[api/orders/slip]', error instanceof Error ? error.message : error);
    return formError(503, MESSAGES.unavailable);
  }
};
