/**
 * สร้าง "ค่าเก่า → ค่าใหม่" สำหรับเก็บใน audit_log.detail (โค้ดล้วน ทดสอบได้ใน tests/admin/)
 *
 * - เก็บเฉพาะช่องที่เปลี่ยนจริง
 * - ช่องลับ (เช่น ลิงก์ทำสำเนา, ลิงก์ของฟรี) เก็บแค่ { changed: true } ห้ามเก็บค่า
 * - audit_log.detail จำกัด 10,000 ไบต์ (ภาษาไทย 1 ตัว = 3 ไบต์) จึงย่อค่าที่ยาว:
 *     ข้อความยาวเกิน 200 ตัว → ตัดแล้วต่อด้วย … พร้อมบอกความยาวเต็ม
 *     รายการ (array) ยาว → บอกจำนวนข้อ และเก็บตัวอย่างแบบย่อ
 *   ถ้ารวมแล้วยังเกิน ช่องที่ใหญ่ที่สุดจะถูกแทนด้วย { changed: true } ไปเรื่อยๆ จนพอดี
 */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface FieldChange {
  old: JsonValue;
  new: JsonValue;
}

export type ChangeEntry = FieldChange | { changed: true };

/** ขนาดสูงสุดของ detail ทั้งก้อน (เผื่อจาก 10,000 ของฐานข้อมูล) */
export const AUDIT_DETAIL_MAX_BYTES = 9000;
const TEXT_PREVIEW = 200;
const LIST_PREVIEW_BYTES = 800;

export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** ย่อค่าหนึ่งค่าให้เหมาะกับการเก็บใน log */
export function compactValue(value: unknown): JsonValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const chars = [...value];
    return chars.length > TEXT_PREVIEW ? `${chars.slice(0, TEXT_PREVIEW).join('')}… (ยาว ${chars.length} ตัว)` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => compactValue(item));
    if (jsonBytes(items) <= LIST_PREVIEW_BYTES) return items;
    // รายการยาว: เก็บจำนวน + ข้อแรกๆ ที่พอดีขนาด
    const preview: JsonValue[] = [];
    for (const item of items) {
      const short = typeof item === 'string' && item.length > 60 ? `${item.slice(0, 60)}…` : item;
      if (jsonBytes([...preview, short]) > LIST_PREVIEW_BYTES) break;
      preview.push(short);
    }
    return { count: value.length, preview };
  }
  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = compactValue(item);
    return out;
  }
  return String(value);
}

/**
 * เทียบ before/after แล้วคืนเฉพาะช่องที่เปลี่ยน
 * @param before ค่าเดิม (null = สร้างใหม่ ทุกช่องถือเป็นค่าใหม่จาก null)
 * @param secretKeys ช่องที่ห้ามเก็บค่า
 */
export function buildChanges(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
  secretKeys: ReadonlySet<string> = new Set(),
): Record<string, ChangeEntry> {
  const changes: Record<string, ChangeEntry> = {};
  for (const key of Object.keys(after)) {
    const oldValue = before ? before[key] : null;
    const newValue = after[key];
    if (before && sameValue(oldValue, newValue)) continue;
    if (!before && (newValue === null || newValue === undefined || (Array.isArray(newValue) && newValue.length === 0))) {
      continue;
    }
    changes[key] = secretKeys.has(key)
      ? { changed: true }
      : { old: compactValue(oldValue), new: compactValue(newValue) };
  }
  return fitChanges(changes);
}

/** ถ้ารวมแล้วเกินขนาด แทนช่องที่ใหญ่ที่สุดด้วย { changed: true } จนพอดี */
export function fitChanges(
  changes: Record<string, ChangeEntry>,
  maxBytes: number = AUDIT_DETAIL_MAX_BYTES - 500,
): Record<string, ChangeEntry> {
  const out = { ...changes };
  while (jsonBytes(out) > maxBytes) {
    const largest = Object.entries(out)
      .filter(([, entry]) => !('changed' in entry))
      .sort((a, b) => jsonBytes(b[1]) - jsonBytes(a[1]))[0];
    if (!largest) break;
    out[largest[0]] = { changed: true };
  }
  return out;
}
