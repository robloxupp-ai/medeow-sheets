import type { APIRoute } from 'astro';
import { formError, formSuccess, guardForm, MESSAGES } from '../../lib/security/guard';
import { quoteRequestSchema } from '../../lib/quotes/schemas';
import { submitQuote } from '../../lib/quotes/service';
import { createSupabaseQuoteRepository } from '../../lib/quotes/repository.server';
import { QUOTE_FILE_MAX_BYTES, QUOTE_SUCCESS_MESSAGE } from '../../lib/quotes/options';

/**
 * POST /api/quotes ขอใบเสนอราคา (ฟอร์มในหน้า /services)
 *
 * guardForm (Origin, rate limit, ขนาดคำขอไม่เกิน 10 MB + ส่วนเผื่อ, ช่องดักบอท, Turnstile, zod)
 *   → เครือข่ายเดียวกันส่งได้ไม่เกิน 5 ครั้งต่อ 24 ชั่วโมง
 *   → ไฟล์แนบ (ไม่บังคับ): ตรวจเนื้อไฟล์จริง xlsx/pdf/png/jpeg/webp (magic bytes) หรือ csv (นามสกุล + เป็นข้อความ)
 *     ตั้งชื่อสุ่ม เก็บใน bucket quote-files (ส่วนตัว แอดมินเปิดผ่าน signed URL เท่านั้น)
 *   → บันทึก quote_requests (status = new)
 */
export const prerender = false;

/** ไฟล์ 10 MB + ช่องข้อความในฟอร์ม (รายละเอียดงานภาษาไทย 2,000 ตัว ~18 KB) และส่วนหัวของ multipart */
const MAX_BODY_BYTES = QUOTE_FILE_MAX_BYTES + 64 * 1024;

export const POST: APIRoute = async ({ request }) => {
  const guarded = await guardForm(request, quoteRequestSchema(), 'FORM_LIMITER', {
    turnstileAction: 'quote',
    maxBodyBytes: MAX_BODY_BYTES,
    successMessage: QUOTE_SUCCESS_MESSAGE,
  });
  if (!guarded.ok) return guarded.response;

  try {
    const result = await submitQuote(createSupabaseQuoteRepository(), {
      ...guarded.data,
      ipHash: guarded.ipHash,
    });

    if (result.ok) return formSuccess(QUOTE_SUCCESS_MESSAGE);

    if (result.reason === 'limit') {
      return formError(
        429,
        'วันนี้ส่งคำขอจากเครือข่ายนี้ครบจำนวนแล้ว ร้านได้รับคำขอก่อนหน้าแล้ว กรุณารอการตอบกลับทางอีเมล หรือลองใหม่พรุ่งนี้',
      );
    }
    return formError(400, MESSAGES.invalid, { [result.field]: result.message });
  } catch (error) {
    console.error('[api/quotes]', error instanceof Error ? error.message : error);
    return formError(503, MESSAGES.unavailable);
  }
};
