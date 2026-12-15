/**
 * schema zod ที่ฟอร์มทุกฟอร์มใช้ซ้ำ (กติกาข้อ 4: ตรวจข้อมูลจากผู้ใช้ฝั่งเซิร์ฟเวอร์เสมอ)
 *
 * ทุกช่องข้อความ:
 * - ตัดอักขระควบคุมและอักขระที่มองไม่เห็นออก (เช่น NUL, zero-width, ตัวกลับทิศข้อความ)
 *   ซึ่งใช้ซ่อนข้อความหลอกตา หรือทำให้ข้อมูลในหลังบ้าน/อีเมลแสดงผลเพี้ยน
 * - จัดรูปตัวอักษรเป็น NFC (สระ/วรรณยุกต์ไทยที่พิมพ์ต่างลำดับกันจะได้ค่าเดียวกัน)
 * ข้อความ error เป็นภาษาไทยที่ลูกค้าอ่านเข้าใจ
 */
import { z } from 'zod';

/** ชื่อช่องดักบอท (honeypot) ต้องว่างเสมอ */
export const HONEYPOT_FIELD = 'website';

// อักขระควบคุม C0/C1 (ยกเว้นขึ้นบรรทัด/แท็บซึ่งจัดการแยก), soft hyphen,
// zero-width, ตัวควบคุมทิศทางข้อความ (bidi), word joiner, BOM, ตัวคั่นบรรทัด/ย่อหน้าของ Unicode
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]/g;
const LINE_SEPARATORS = /[\u2028\u2029]/g;

/** ล้างข้อความบรรทัดเดียว: ตัดอักขระที่มองไม่เห็น เปลี่ยนขึ้นบรรทัด/แท็บเป็นช่องว่าง ตัดช่องว่างหัวท้าย */
export function cleanSingleLine(value: string): string {
  return value
    .normalize('NFC')
    .replace(INVISIBLE, '')
    .replace(/[\r\n\t\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** ล้างข้อความหลายบรรทัด: เก็บการขึ้นบรรทัดไว้ (แปลงเป็น \n) และแท็บ */
export function cleanMultiLine(value: string): string {
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(LINE_SEPARATORS, '\n')
    .replace(INVISIBLE, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

/** ค่าจากฟอร์มที่ไม่ใช่ข้อความ (เช่น ไฟล์) ให้เป็นค่าว่าง แล้ว schema จะแจ้ง error เอง */
const asString = (value: unknown): unknown => (typeof value === 'string' ? value : value ?? '');

/** ชื่อ: 1–100 ตัวอักษรหลังตัดช่องว่าง */
export const nameSchema = z.preprocess(
  (v) => cleanSingleLine(String(asString(v))),
  z
    .string()
    .min(1, { error: 'กรุณากรอกชื่อ' })
    .max(100, { error: 'ชื่อยาวเกิน 100 ตัวอักษร' }),
);

/** อีเมล: รูปแบบถูกต้อง ไม่เกิน 254 ตัว แปลงเป็นตัวพิมพ์เล็ก */
export const emailSchema = z.preprocess(
  (v) => cleanSingleLine(String(asString(v))).replace(/\s+/g, '').toLowerCase(),
  z
    .string()
    .min(1, { error: 'กรุณากรอกอีเมล' })
    .max(254, { error: 'อีเมลยาวเกิน 254 ตัวอักษร' })
    .pipe(z.email({ error: 'รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.com' })),
);

export const LONG_TEXT_MAX = 2000;

/** ข้อความยาว (รายละเอียดงาน, หมายเหตุ) ไม่เกิน max ตัว (ค่าเริ่มต้น 2000) */
export function longTextSchema(options: { max?: number; required?: boolean; label?: string } = {}) {
  const { max = LONG_TEXT_MAX, required = true, label = 'ข้อความ' } = options;
  const base = z
    .string()
    .max(max, { error: `${label}ยาวเกิน ${max.toLocaleString('th-TH')} ตัวอักษร` });
  return z.preprocess(
    (v) => cleanMultiLine(String(asString(v))),
    required ? base.min(1, { error: `กรุณากรอก${label}` }) : base,
  );
}

/** ข้อความสั้นทั่วไป (บรรทัดเดียว) เช่น เลขอ้างอิง หัวข้อ */
export function shortTextSchema(options: { max?: number; required?: boolean; label?: string } = {}) {
  const { max = 200, required = true, label = 'ข้อมูล' } = options;
  const base = z.string().max(max, { error: `${label}ยาวเกิน ${max} ตัวอักษร` });
  return z.preprocess(
    (v) => cleanSingleLine(String(asString(v))),
    required ? base.min(1, { error: `กรุณากรอก${label}` }) : base,
  );
}

// YYYY-MM-DD หรือ YYYY-MM-DDTHH:mm[:ss[.sss]] ตามด้วยเขตเวลา (Z หรือ ±HH:mm) ได้
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * แปลงวันเวลาจากฟอร์มเป็น Date
 * รับรูปแบบของ <input type="date"> และ <input type="datetime-local"> หรือ ISO 8601
 * ถ้าไม่ระบุเขตเวลา ถือเป็นเวลาไทย (UTC+7) เพราะลูกค้าส่วนใหญ่อยู่ในไทย
 * คืน null ถ้ารูปแบบผิด หรือวันที่ไม่มีจริง (เช่น 31 ก.พ.)
 */
export function parseDateTime(value: string): Date | null {
  const match = DATE_TIME_PATTERN.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00', zone] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  // ตรวจว่าวันที่มีจริง
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  const offset = zone ?? '+07:00';
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset === 'Z' ? 'Z' : offset}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** วันเวลา: คืนค่าเป็น Date กำหนดช่วงที่ยอมรับได้ด้วย min/max */
export function dateTimeSchema(options: { min?: Date; max?: Date; label?: string } = {}) {
  const { min, max, label = 'วันเวลา' } = options;
  return z
    .unknown()
    .transform((v, ctx) => {
      const text = typeof v === 'string' ? cleanSingleLine(v) : '';
      if (!text) {
        ctx.addIssue({ code: 'custom', message: `กรุณาเลือก${label}` });
        return z.NEVER;
      }
      const date = parseDateTime(text);
      if (!date) {
        ctx.addIssue({ code: 'custom', message: `${label}ไม่ถูกต้อง` });
        return z.NEVER;
      }
      if (min && date < min) {
        ctx.addIssue({ code: 'custom', message: `${label}เร็วเกินไป` });
        return z.NEVER;
      }
      if (max && date > max) {
        ctx.addIssue({ code: 'custom', message: `${label}ช้าเกินไป` });
        return z.NEVER;
      }
      return date;
    });
}

/**
 * checkbox ยินยอม (เช่น ยอมรับนโยบายความเป็นส่วนตัว) ต้องติ๊กเท่านั้น
 * checkbox ที่ติ๊กส่งค่า "on" (หรือ value ที่ตั้งไว้) ถ้าไม่ติ๊กจะไม่ส่งค่ามาเลย
 */
export const consentSchema = z.preprocess(
  (v) => v === true || v === 'on' || v === 'true' || v === '1' || v === 'yes',
  z.literal(true, { error: 'กรุณาติ๊กยอมรับก่อนส่ง' }),
);

/**
 * แปลงผลตรวจที่ไม่ผ่านเป็น { ชื่อช่อง: ข้อความแรก } ไว้แสดงใต้ช่องกรอก
 * ช่องที่ไม่อยู่ในฟอร์ม (path ว่าง) ใช้ชื่อ "_form"
 */
export function fieldErrorsOf(error: z.ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : '_form';
    if (!(key in result)) result[key] = issue.message;
  }
  return result;
}
