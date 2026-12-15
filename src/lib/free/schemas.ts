/**
 * schema zod ของฟอร์มรับของฟรี (POST /api/free) ตรวจฝั่งเซิร์ฟเวอร์ (กติกาข้อ 4)
 * z.object ตัดช่องที่ไม่รู้จักทิ้ง (เช่น unsubscribed_at ที่มีคนแอบส่งมา จะไม่ถูกบันทึก)
 */
import { z } from 'zod';
import { emailSchema, nameSchema, WRONG_TYPE_MESSAGE } from '../security/validate';
import { SIGNUP_ID_PATTERN, UNSUBSCRIBE_TOKEN_PATTERN } from '../unsubscribe';

/**
 * checkbox ยินยอมรับข่าวสาร (ไม่บังคับ ไม่ติ๊กไว้ก่อน)
 * ไม่ติ๊ก = เบราว์เซอร์ไม่ส่งค่ามา → false / ติ๊ก = "on" → true / ชนิดอื่น → error
 */
const optionalConsentSchema = z.preprocess((v) => {
  if (v === undefined || v === null || v === '' || v === 'false') return false;
  if (v === 'on' || v === 'true' || v === '1' || v === 'yes') return true;
  return v;
}, z.boolean({ error: WRONG_TYPE_MESSAGE }));

export const freeSignupSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  consent_marketing: optionalConsentSchema,
});

export type FreeSignupInput = z.output<typeof freeSignupSchema>;

/**
 * ค่าจากลิงก์ยกเลิกรับข่าวสาร (?id=&t=) หรือจากปุ่มยืนยันในหน้า /unsubscribe
 * ตรวจแค่รูปแบบที่นี่ ความถูกต้องของโทเคนตรวจต่อด้วย verifyUnsubscribeToken()
 */
export const unsubscribeSchema = z.object({
  id: z.string({ error: WRONG_TYPE_MESSAGE }).trim().toLowerCase().regex(SIGNUP_ID_PATTERN),
  t: z.string({ error: WRONG_TYPE_MESSAGE }).trim().regex(UNSUBSCRIBE_TOKEN_PATTERN),
});
