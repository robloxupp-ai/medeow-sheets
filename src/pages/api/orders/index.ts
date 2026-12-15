import type { APIRoute } from 'astro';
import { formError, formSuccess, guardForm, MESSAGES } from '../../../lib/security/guard';
import { createOrderSchema } from '../../../lib/orders/schemas';
import { createOrder } from '../../../lib/orders/service';
import { createSupabaseOrderRepository } from '../../../lib/orders/repository.server';

/**
 * POST /api/orders สร้างออร์เดอร์ใหม่ (ฟอร์มในหน้า /checkout/[slug])
 *
 * guardForm (Origin, rate limit, ขนาด, ช่องดักบอท, Turnstile, zod)
 *   → อ่านราคาจากฐานข้อมูลด้วย slug (ไม่รับราคาจากเบราว์เซอร์ กติกาข้อ 5)
 *   → สุ่มเศษสตางค์ให้ยอดไม่ซ้ำกับออร์เดอร์ที่ค้าง, สุ่มรหัสออร์เดอร์, สร้างโทเคนลับเก็บเป็นแฮช
 *   → ตอบ redirect ไป /checkout/pay/<code>?t=<โทเคน>
 */
export const prerender = false;

const REASON_MESSAGES = {
  unavailable: 'สินค้านี้ยังไม่เปิดขาย หรือปิดรับชั่วคราว กรุณากลับไปดูที่หน้าสินค้า',
  closed: 'ร้านปิดรับออร์เดอร์ชั่วคราว กรุณากลับมาสั่งซื้อใหม่ภายหลัง',
  too_many_pending:
    'มีออร์เดอร์ที่ยังรอโอนจากเครือข่ายนี้หลายรายการแล้ว กรุณาโอนและแนบสลิปของออร์เดอร์เดิมก่อน หรือรอให้ออร์เดอร์เดิมหมดเวลา',
  busy: 'ตอนนี้มีออร์เดอร์รอโอนเยอะ กรุณาลองใหม่อีกครั้งในอีกสักครู่',
} as const;

export const POST: APIRoute = async ({ request }) => {
  const guarded = await guardForm(request, createOrderSchema, 'FORM_LIMITER', {
    turnstileAction: 'order',
    successMessage: 'สร้างออร์เดอร์แล้ว',
  });
  if (!guarded.ok) return guarded.response;

  try {
    const { slug, name, email } = guarded.data;
    const result = await createOrder(createSupabaseOrderRepository(), {
      slug,
      name,
      email,
      ipHash: guarded.ipHash,
    });

    if (!result.ok) {
      const status = result.reason === 'too_many_pending' ? 429 : result.reason === 'busy' ? 503 : 409;
      return formError(status, REASON_MESSAGES[result.reason]);
    }

    const redirect = `/checkout/pay/${result.code}?t=${encodeURIComponent(result.token)}`;
    return formSuccess('สร้างออร์เดอร์แล้ว กำลังไปหน้าชำระเงิน…', { redirect });
  } catch (error) {
    console.error('[api/orders]', error instanceof Error ? error.message : error);
    return formError(503, MESSAGES.unavailable);
  }
};
