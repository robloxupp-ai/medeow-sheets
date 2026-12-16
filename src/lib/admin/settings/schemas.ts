/**
 * zod ของหน้าตั้งค่าร้าน /admin/settings (ใช้ได้ทั้งฝั่งเบราว์เซอร์และเซิร์ฟเวอร์)
 * ช่วงค่าตรงกับ CHECK settings_known_value_types ใน supabase/migrations/*_core_schema.sql
 */
import { z } from 'zod';
import { cleanSingleLine, WRONG_TYPE_MESSAGE } from '../../security/validate';
import { confirmSchema } from '../products/schemas';

export const SETTING_KEYS = [
  'shop_open',
  'announcement',
  'delivery_promise',
  'order_expiry_hours',
  'slip_retention_days',
  'quote_file_retention_days',
  'free_template_url',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** ค่าที่หน้าร้านอ่านได้โดยไม่ล็อกอิน (ต้องตรงกับ migration) ใช้ตอนต้องสร้างแถวใหม่ */
export const SETTING_IS_PUBLIC: Readonly<Record<SettingKey, boolean>> = {
  shop_open: true,
  announcement: true,
  delivery_promise: true,
  order_expiry_hours: false,
  slip_retention_days: false,
  quote_file_retention_days: false,
  free_template_url: false,
};

/** ค่าที่ไม่บันทึกค่าเก่า/ใหม่ลง audit_log (บันทึกแค่ว่ามีการเปลี่ยน) */
export const SECRET_SETTING_KEYS: ReadonlySet<SettingKey> = new Set(['free_template_url']);

export const SETTING_LIMITS = {
  announcement: 300,
  delivery_promise: 100,
  order_expiry_hours: { min: 1, max: 720 },
  slip_retention_days: { min: 1, max: 3650 },
  quote_file_retention_days: { min: 1, max: 3650 },
  free_template_url: 500,
} as const;

export const FREE_TEMPLATE_URL_PREFIX = 'https://docs.google.com/';

export interface ShopSettings {
  shop_open: boolean;
  announcement: string;
  delivery_promise: string;
  order_expiry_hours: number;
  slip_retention_days: number;
  quote_file_retention_days: number;
  free_template_url: string;
}

const str = () => z.string({ error: WRONG_TYPE_MESSAGE });
const single = (v: unknown) => (typeof v === 'string' ? cleanSingleLine(v) : v ?? '');

function intField(label: string, unit: string, range: { min: number; max: number }) {
  return z.preprocess(single, str()).transform((value, ctx) => {
    if (!/^\d{1,5}$/.test(value)) {
      ctx.addIssue({ code: 'custom', message: `กรุณากรอก${label}เป็นจำนวนเต็ม` });
      return z.NEVER;
    }
    const n = Number(value);
    if (n < range.min || n > range.max) {
      ctx.addIssue({
        code: 'custom',
        message: `${label}ต้องอยู่ระหว่าง ${range.min}–${range.max.toLocaleString('th-TH')} ${unit}`,
      });
      return z.NEVER;
    }
    return n;
  });
}

export const settingsFormSchema = z.object({
  // ช่องติ๊ก: ติ๊ก = ส่ง "on" มา, ไม่ติ๊ก = ไม่ส่งเลย
  shop_open: z.unknown().transform((value, ctx) => {
    if (value === undefined || value === null || value === '' || value === 'false') return false;
    if (value === 'on' || value === 'true') return true;
    ctx.addIssue({ code: 'custom', message: WRONG_TYPE_MESSAGE });
    return z.NEVER;
  }),
  announcement: z.preprocess(
    single,
    str().max(SETTING_LIMITS.announcement, { error: `ข้อความประกาศยาวไม่เกิน ${SETTING_LIMITS.announcement} ตัวอักษร` }),
  ),
  delivery_promise: z.preprocess(
    single,
    str()
      .min(1, { error: 'กรุณากรอกระยะเวลาส่งลิงก์ เช่น 24 ชั่วโมง' })
      .max(SETTING_LIMITS.delivery_promise, {
        error: `ระยะเวลาส่งลิงก์ยาวไม่เกิน ${SETTING_LIMITS.delivery_promise} ตัวอักษร`,
      }),
  ),
  order_expiry_hours: intField('เวลาหมดอายุออร์เดอร์', 'ชั่วโมง', SETTING_LIMITS.order_expiry_hours),
  slip_retention_days: intField('จำนวนวันเก็บสลิป', 'วัน', SETTING_LIMITS.slip_retention_days),
  quote_file_retention_days: intField('จำนวนวันเก็บไฟล์แนบ', 'วัน', SETTING_LIMITS.quote_file_retention_days),
  free_template_url: z.preprocess(
    (v) => (typeof v === 'string' ? cleanSingleLine(v).replace(/\s+/g, '') : v ?? ''),
    str()
      .max(SETTING_LIMITS.free_template_url, { error: 'ลิงก์ยาวเกิน 500 ตัวอักษร' })
      .refine(
        (v) => {
          if (v === '') return true;
          if (!v.startsWith(FREE_TEMPLATE_URL_PREFIX)) return false;
          try {
            return new URL(v).hostname === 'docs.google.com';
          } catch {
            return false;
          }
        },
        { error: `ลิงก์ของฟรีต้องขึ้นต้นด้วย ${FREE_TEMPLATE_URL_PREFIX} (หรือเว้นว่าง)` },
      ),
  ),
  confirm: confirmSchema,
});

export type SettingsFormInput = z.output<typeof settingsFormSchema>;
