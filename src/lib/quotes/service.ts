/**
 * ขั้นตอนบันทึกคำขอใบเสนอราคา (เรียกจาก POST /api/quotes หลังผ่าน guardForm แล้ว)
 *
 *   1. เครือข่ายเดียวกัน (ip_hash) ส่งได้ไม่เกิน MAX_QUOTES_PER_IP_PER_DAY ครั้งใน 24 ชั่วโมง
 *   2. ไฟล์แนบ (ถ้ามี): ตรวจชนิดจากเนื้อไฟล์จริงและขนาด → ตั้งชื่อสุ่ม → เก็บใน bucket quote-files (ส่วนตัว)
 *   3. บันทึกแถวใน quote_requests (ถ้าบันทึกไม่สำเร็จ ลบไฟล์ที่เพิ่งอัปโหลดทิ้ง ไม่ให้มีไฟล์ค้างไร้เจ้าของ)
 *
 * รับ QuoteRepository เข้ามา (ตัวจริงอยู่ใน repository.server.ts) เทสต์จึงใช้ตัวปลอมได้
 */
import { checkUploadedFile, randomFileName } from '../security/files';
import { MAX_QUOTES_PER_IP_PER_DAY, QUOTE_FILE_MAX_BYTES, QUOTE_FILE_TYPES } from './options';
import { frequencyLabel, type QuoteRequestInput } from './schemas';

export interface NewQuote {
  name: string;
  email: string;
  task: string;
  frequency: string;
  hoursEach: number;
  tool: string;
  filePath: string | null;
  deadline: string;
  budget: string | null;
  ipHash: string;
}

export interface QuoteRepository {
  countSinceByIp(ipHash: string, since: Date): Promise<number>;
  uploadFile(path: string, file: Blob, contentType: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  insertQuote(quote: NewQuote): Promise<void>;
}

export type SubmitQuoteResult =
  | { ok: true }
  | { ok: false; reason: 'limit' }
  | { ok: false; reason: 'field'; field: 'file'; message: string };

export async function submitQuote(
  repo: QuoteRepository,
  input: QuoteRequestInput & { ipHash: string },
  now: Date = new Date(),
): Promise<SubmitQuoteResult> {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  if ((await repo.countSinceByIp(input.ipHash, since)) >= MAX_QUOTES_PER_IP_PER_DAY) {
    return { ok: false, reason: 'limit' };
  }

  let filePath: string | null = null;
  if (input.file) {
    const checked = await checkUploadedFile(input.file, {
      allowedTypes: QUOTE_FILE_TYPES,
      maxBytes: QUOTE_FILE_MAX_BYTES,
    });
    if (!checked.ok) return { ok: false, reason: 'field', field: 'file', message: checked.error };
    filePath = randomFileName(checked.type, now);
    await repo.uploadFile(filePath, input.file, checked.type);
  }

  try {
    await repo.insertQuote({
      name: input.name,
      email: input.email,
      task: input.task,
      frequency: frequencyLabel(input.frequency),
      hoursEach: input.hours_each,
      tool: input.tool,
      filePath,
      deadline: input.deadline,
      budget: input.budget,
      ipHash: input.ipHash,
    });
  } catch (error) {
    if (filePath) {
      await repo.removeFile(filePath).catch((removeError: unknown) => {
        console.error(
          '[quotes] remove orphan file failed:',
          removeError instanceof Error ? removeError.message : removeError,
        );
      });
    }
    throw error;
  }

  return { ok: true };
}
