import type { APIRoute } from 'astro';
import { formError, formSuccess, guardForm, MESSAGES } from '../../lib/security/guard';
import { orderLookupSchema } from '../../lib/orders/schemas';
import { lookupOrderStatus } from '../../lib/orders/service';
import { createSupabaseOrderRepository } from '../../lib/orders/repository.server';
import { formatSatangExact } from '../../lib/orders/format';

/**
 * POST /api/order-status เช็กสถานะด้วยเลขออร์เดอร์ + อีเมล (ฟอร์มในหน้า /order-status)
 * - LOOKUP_LIMITER + Turnstile (กันเดาเลขออร์เดอร์/อีเมลรัวๆ)
 * - รหัสไม่มี หรืออีเมลไม่ตรง → ตอบ "ไม่พบออร์เดอร์" ข้อความและสถานะ HTTP เดียวกันทุกกรณี
 * - ห้ามส่งลิงก์ทำสำเนา หรือโทเคนของหน้าชำระเงินกลับไปในคำตอบนี้
 */
export const prerender = false;

const NOT_FOUND =
  'ไม่พบออร์เดอร์ กรุณาตรวจเลขออร์เดอร์และอีเมลที่ใช้สั่งซื้ออีกครั้ง (เลขออร์เดอร์อยู่ในหน้ายืนยันหลังแนบสลิป)';

export const POST: APIRoute = async ({ request }) => {
  const guarded = await guardForm(request, orderLookupSchema, 'LOOKUP_LIMITER', {
    turnstileAction: 'lookup',
    successMessage: NOT_FOUND,
  });
  if (!guarded.ok) return guarded.response;

  try {
    const found = await lookupOrderStatus(
      createSupabaseOrderRepository(),
      guarded.data.code,
      guarded.data.email,
    );
    if (!found) return formError(404, NOT_FOUND);

    // SafeForm แสดงข้อความนี้ด้วย textContent (ไม่ตีความเป็น HTML)
    const message = [
      `ออร์เดอร์ ${found.code} · ${found.productName} · ยอด ${formatSatangExact(found.amountSatang)}`,
      `สถานะ: ${found.view.label}`,
      found.view.detail,
    ].join('\n');
    return formSuccess(message);
  } catch (error) {
    console.error('[api/order-status]', error instanceof Error ? error.message : error);
    return formError(503, MESSAGES.unavailable);
  }
};
