/**
 * ตัวช่วยฟอร์มหลังบ้านที่ใช้ได้ทั้งฝั่งเบราว์เซอร์และฝั่งเซิร์ฟเวอร์ (ห้าม import โค้ดฝั่งเซิร์ฟเวอร์ในไฟล์นี้)
 *
 * ฟอร์มสินค้ามีช่องรายการที่เพิ่ม/ลบแถวได้ ตั้งชื่อช่องแบบ "features.0", "features.1", "faq.0.q"
 * - เบราว์เซอร์: แปลง FormData เป็น object รูปแบบเดียวกับ parseBody() ของเซิร์ฟเวอร์ แล้วตรวจด้วย zod ตัวเดียวกัน
 * - error ของ zod ใช้ path เต็ม (features.2) เป็นชื่อช่อง SafeForm จึงแสดง error ใต้แถวที่ผิดได้ตรงตัว
 */
import type { z } from 'zod';

export type FormFields = Record<string, unknown>;

/** FormData → object (ชื่อซ้ำ = array) เหมือน parseBody() ใน src/lib/security/guard.ts */
export function formDataToFields(form: FormData): FormFields {
  const fields: FormFields = {};
  for (const [key, value] of form.entries()) {
    if (key in fields) {
      const existing = fields[key];
      fields[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else {
      fields[key] = value;
    }
  }
  return fields;
}

/** error ของ zod → { ชื่อช่อง: ข้อความ } โดยใช้ path เต็ม เช่น "features.2", "faq.0.q" */
export function fieldErrorsByPath(error: z.ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_form';
    if (!(key in result)) result[key] = issue.message;
  }
  return result;
}

/**
 * ดึงค่าช่องรายการ "prefix.N" เรียงตาม N เป็น array
 * (เบราว์เซอร์จัดเลขแถวใหม่ทุกครั้งที่เพิ่ม/ลบ เลขจึงเรียงต่อกันเสมอ ถ้าไม่ต่อกันก็ยังเรียงตามเลข)
 */
export function collectIndexed(fields: FormFields, prefix: string): unknown[] {
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(\\d{1,3})$`);
  return Object.keys(fields)
    .map((key) => ({ key, match: pattern.exec(key) }))
    .filter((entry): entry is { key: string; match: RegExpExecArray } => entry.match !== null)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .map((entry) => fields[entry.key]);
}

/** ดึงช่องรายการแบบมีหลายช่องย่อย "prefix.N.sub" เช่น faq.0.q / faq.0.a */
export function collectIndexedObjects(fields: FormFields, prefix: string, subs: readonly string[]): Record<string, unknown>[] {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}\\.(\\d{1,3})\\.(${subs.join('|')})$`);
  const rows = new Map<number, Record<string, unknown>>();
  for (const key of Object.keys(fields)) {
    const match = pattern.exec(key);
    if (!match) continue;
    const index = Number(match[1]);
    const row = rows.get(index) ?? {};
    row[match[2]] = fields[key];
    rows.set(index, row);
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row);
}
