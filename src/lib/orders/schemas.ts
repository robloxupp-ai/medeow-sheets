/**
 * schema zod ของฟอร์มระบบสั่งซื้อ (ใช้กับ guardForm ฝั่งเซิร์ฟเวอร์ กติกาข้อ 4)
 * z.object ตัดช่องที่ไม่รู้จักทิ้ง: ถ้ามีคนแอบส่ง price/amount มา ก็ไม่ถูกใช้ (ราคาอ่านจากฐานข้อมูล)
 */
import { z } from 'zod';
import { consentSchema, dateTimeSchema, emailSchema, nameSchema, WRONG_TYPE_MESSAGE } from '../security/validate';
import { ACCESS_TOKEN_PATTERN, normalizeOrderCode, ORDER_CODE_PATTERN } from './codes';

const slugSchema = z
  .string({ error: WRONG_TYPE_MESSAGE })
  .trim()
  .toLowerCase()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { error: 'ไม่พบสินค้านี้' });

/** POST /api/orders */
export const createOrderSchema = z.object({
  slug: slugSchema,
  name: nameSchema,
  email: emailSchema,
  consent: consentSchema,
});

/** รหัสออร์เดอร์ที่ลูกค้าพิมพ์ (รับตัวเล็ก/ไม่มี MS- ได้) */
export const orderCodeInputSchema = z.preprocess(
  (v) => (typeof v === 'string' ? normalizeOrderCode(v) : v ?? ''),
  z
    .string({ error: WRONG_TYPE_MESSAGE })
    .min(1, { error: 'กรุณากรอกเลขออร์เดอร์' })
    .regex(ORDER_CODE_PATTERN, { error: 'เลขออร์เดอร์มีรูปแบบ MS- ตามด้วย 5 ตัว เช่น MS-7K3Q9' }),
);

const tokenSchema = z
  .string({ error: WRONG_TYPE_MESSAGE })
  .regex(ACCESS_TOKEN_PATTERN, { error: 'ลิงก์ไม่ถูกต้อง กรุณาเปิดจากลิงก์หน้าชำระเงินเดิม' });

/**
 * POST /api/orders/[code]/slip
 * ไฟล์ตรวจแค่ว่า "เป็นไฟล์" ที่นี่ ส่วนชนิดจริง (magic bytes) และขนาด ตรวจต่อใน attachSlip()
 * วันเวลาโอนตรวจช่วงกว้างๆ ที่นี่ แล้วตรวจกับเวลาที่สั่งซื้อจริงอีกชั้นใน attachSlip()
 */
export function slipUploadSchema(now: Date = new Date()) {
  return z.object({
    token: tokenSchema,
    slip: z.custom<Blob>((v) => v instanceof Blob && v.size > 0, { error: 'กรุณาแนบรูปสลิป' }),
    transfer_at: dateTimeSchema({
      label: 'วันเวลาที่โอน',
      min: new Date(now.getTime() - 31 * 24 * 3_600_000),
      max: new Date(now.getTime() + 15 * 60_000),
    }),
  });
}

/** POST /api/order-status */
export const orderLookupSchema = z.object({
  code: orderCodeInputSchema,
  email: emailSchema,
});
