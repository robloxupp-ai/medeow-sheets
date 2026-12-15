import type { APIRoute } from 'astro';
import { formError, formSuccess, guardForm, MESSAGES } from '../../lib/security/guard';
import { freeSignupSchema } from '../../lib/free/schemas';
import {
  FREE_LIMIT_MESSAGE,
  FREE_LINK_BY_EMAIL_MESSAGE,
  FREE_LINK_READY_MESSAGE,
  submitFreeSignup,
} from '../../lib/free/service';
import { createSupabaseFreeRepository } from '../../lib/free/repository.server';

/**
 * POST /api/free ลงชื่อรับเทมเพลตฟรี (ฟอร์มในหน้า /free)
 *
 * guardForm (Origin, rate limit, ขนาดคำขอ, ช่องดักบอท, Turnstile, zod)
 *   → เครือข่ายเดียวกันลงชื่อใหม่ได้ไม่เกิน 10 ครั้งต่อ 24 ชั่วโมง
 *   → upsert free_signups ตามอีเมล (อีเมลซ้ำ = อัปเดตแถวเดิม)
 *   → ตอบลิงก์ของฟรีจาก settings.free_template_url (ยังไม่ตั้ง = แจ้งว่าจะส่งทางอีเมล)
 *
 * คำตอบเหมือนกันทุกกรณี ไม่ว่าอีเมลนี้เคยลงชื่อแล้วหรือไม่
 */
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const guarded = await guardForm(request, freeSignupSchema, 'FORM_LIMITER', {
    turnstileAction: 'free',
    successMessage: FREE_LINK_BY_EMAIL_MESSAGE,
  });
  if (!guarded.ok) return guarded.response;

  try {
    const result = await submitFreeSignup(createSupabaseFreeRepository(), {
      ...guarded.data,
      ipHash: guarded.ipHash,
    });

    if (!result.ok) return formError(429, FREE_LIMIT_MESSAGE);

    if (result.templateUrl) {
      return formSuccess(FREE_LINK_READY_MESSAGE, { data: { templateUrl: result.templateUrl } });
    }
    return formSuccess(FREE_LINK_BY_EMAIL_MESSAGE);
  } catch (error) {
    console.error('[api/free]', error instanceof Error ? error.message : error);
    return formError(503, MESSAGES.unavailable);
  }
};
