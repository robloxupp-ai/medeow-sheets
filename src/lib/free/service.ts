/**
 * ขั้นตอนบันทึกผู้ลงชื่อรับของฟรี (เรียกจาก POST /api/free หลังผ่าน guardForm แล้ว)
 *
 *   1. เครือข่ายเดียวกัน (ip_hash) ลงชื่อใหม่ได้ไม่เกิน MAX_FREE_SIGNUPS_PER_IP_PER_DAY ครั้งใน 24 ชั่วโมง
 *      (กันบอทกรอกอีเมลมั่วจนฐานข้อมูลฟรี 500 MB เต็ม)
 *   2. บันทึกแบบ upsert ตามอีเมล: อีเมลซ้ำ = อัปเดตแถวเดิม ไม่เพิ่มแถวใหม่
 *      ติ๊กยินยอม = ล้าง unsubscribed_at (สมัครรับข่าวใหม่) / ไม่ติ๊ก = consent_marketing เป็น false
 *   3. อ่านลิงก์ของฟรีจาก settings.free_template_url (ยังไม่ตั้ง = null หน้าเว็บบอกว่าจะส่งทางอีเมล)
 *
 * คำตอบเหมือนกันทุกกรณี ไม่ว่าอีเมลเคยลงชื่อแล้วหรือไม่ (ไม่ให้ใครใช้ฟอร์มนี้เช็กว่าอีเมลไหนอยู่ในรายชื่อ)
 * รับ FreeRepository เข้ามา (ตัวจริงอยู่ใน repository.server.ts) เทสต์จึงใช้ตัวปลอมได้
 */
import type { FreeSignupInput } from './schemas';

export const MAX_FREE_SIGNUPS_PER_IP_PER_DAY = 10;

/** ข้อความหลังลงชื่อสำเร็จ (หน้า /free แสดงใต้หัวข้อ "ลงชื่อเรียบร้อยแล้ว") */
export const FREE_LINK_READY_MESSAGE = 'กดปุ่มด้านล่างเพื่อทำสำเนาเทมเพลตเข้า Google Drive ของคุณ';
export const FREE_LINK_BY_EMAIL_MESSAGE = 'ลิงก์จะส่งให้ทางอีเมล';
export const FREE_LIMIT_MESSAGE =
  'วันนี้ลงชื่อจากเครือข่ายนี้ครบจำนวนแล้ว ถ้าเคยลงชื่อไปแล้ว ลิงก์จะส่งให้ทางอีเมล หรือลองใหม่พรุ่งนี้';

export interface FreeSignupRecord {
  name: string;
  email: string;
  consentMarketing: boolean;
  ipHash: string;
}

export interface FreeRepository {
  /** จำนวนแถวที่ "สร้างใหม่" จาก ip_hash นี้ ตั้งแต่เวลา since */
  countNewSinceByIp(ipHash: string, since: Date): Promise<number>;
  /** เพิ่มแถวใหม่ หรืออัปเดตแถวเดิมถ้าอีเมลซ้ำ */
  upsertSignup(signup: FreeSignupRecord): Promise<void>;
  /** ค่าใน settings.free_template_url (ยังไม่มี = null) */
  getFreeTemplateUrl(): Promise<string | null>;
}

export type SubmitFreeSignupResult = { ok: true; templateUrl: string | null } | { ok: false; reason: 'limit' };

/** รับเฉพาะลิงก์ https://docs.google.com/... (ตรงกับ CHECK ในฐานข้อมูล) อย่างอื่นถือว่ายังไม่ได้ตั้ง */
export function normalizeTemplateUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.hostname === 'docs.google.com' ? url.href : null;
  } catch {
    return null;
  }
}

export async function submitFreeSignup(
  repo: FreeRepository,
  input: FreeSignupInput & { ipHash: string },
  now: Date = new Date(),
): Promise<SubmitFreeSignupResult> {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  if ((await repo.countNewSinceByIp(input.ipHash, since)) >= MAX_FREE_SIGNUPS_PER_IP_PER_DAY) {
    return { ok: false, reason: 'limit' };
  }

  await repo.upsertSignup({
    name: input.name,
    email: input.email,
    consentMarketing: input.consent_marketing,
    ipHash: input.ipHash,
  });

  // ลงชื่อสำเร็จแล้ว ถ้าอ่านลิงก์ไม่ได้ ให้ตอบว่าจะส่งทางอีเมล (เจ้าของร้านเห็นรายชื่อในหลังบ้าน)
  let templateUrl: string | null = null;
  try {
    templateUrl = normalizeTemplateUrl(await repo.getFreeTemplateUrl());
  } catch (error) {
    console.error('[free] read free_template_url failed:', error instanceof Error ? error.message : error);
  }
  return { ok: true, templateUrl };
}
