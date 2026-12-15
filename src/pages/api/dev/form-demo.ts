import type { APIRoute } from 'astro';
import { z } from 'zod';
import { formSuccess, guardForm } from '../../../lib/security/guard';
import { consentSchema, emailSchema, longTextSchema, nameSchema } from '../../../lib/security/validate';

/**
 * API ตัวอย่างของ SafeForm ใช้ทดสอบชุดป้องกันฟอร์มตอน npm run dev เท่านั้น (ไม่บันทึกอะไร)
 * บนเว็บจริง (build) ตอบ 404 เสมอ
 */
export const prerender = false;

const schema = z.object({
  name: nameSchema,
  email: emailSchema,
  message: longTextSchema({ required: false, label: 'ข้อความ' }),
  consent: consentSchema,
});

export const POST: APIRoute = async ({ request }) => {
  if (!import.meta.env.DEV) return new Response(null, { status: 404 });

  const result = await guardForm(request, schema, 'FORM_LIMITER', { turnstileAction: 'demo' });
  if (!result.ok) return result.response;

  return formSuccess(`ผ่านทุกด่านแล้ว (ตัวอย่าง ไม่ได้บันทึก) ชื่อ: ${result.data.name}`);
};
