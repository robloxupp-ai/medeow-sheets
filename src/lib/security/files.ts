/**
 * ตรวจไฟล์ที่ลูกค้าอัปโหลด (เช่น สลิปโอนเงิน)
 *
 * - ดูชนิดไฟล์จาก "ไบต์แรกของไฟล์จริง" (magic bytes) ไม่เชื่อนามสกุลหรือ Content-Type ที่เบราว์เซอร์บอก
 *   เพราะเปลี่ยนชื่อ virus.exe เป็น slip.jpg ได้ง่ายๆ
 * - จำกัดขนาด (ค่าเริ่มต้น 5 MB)
 * - ตั้งชื่อไฟล์ใหม่แบบสุ่มทุกครั้ง ห้ามใช้ชื่อไฟล์จากลูกค้า (กันชื่อแปลกๆ เช่น ../../ หรือชื่อซ้ำทับไฟล์อื่น)
 * ไฟล์เก็บใน bucket ส่วนตัวเท่านั้น และเปิดดูผ่าน signed URL อายุสั้น (กติกาข้อ 8)
 */

export type AllowedFileType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export const FILE_EXTENSIONS: Readonly<Record<AllowedFileType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/** ชนิดรูปที่รับเป็นสลิป */
export const IMAGE_TYPES: readonly AllowedFileType[] = ['image/jpeg', 'image/png', 'image/webp'];

export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;

/** จำนวนไบต์แรกที่ต้องอ่านเพื่อดูชนิดไฟล์ */
const SNIFF_BYTES = 16;

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

/** ดูชนิดไฟล์จากไบต์แรก คืน null ถ้าไม่ใช่ชนิดที่รู้จัก */
export function detectFileType(bytes: Uint8Array): AllowedFileType | null {
  // JPEG: FF D8 FF
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // WebP: "RIFF" ???? "WEBP"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  // PDF: "%PDF-"
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

export interface FileCheckOptions {
  allowedTypes?: readonly AllowedFileType[];
  maxBytes?: number;
}

export type FileCheckResult =
  | { ok: true; type: AllowedFileType; extension: string; size: number }
  | { ok: false; error: string };

function formatMb(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

/**
 * ตรวจไฟล์จากฟอร์ม (File / Blob) คืนชนิดจริงหรือข้อความ error ภาษาไทยที่ลูกค้าอ่านเข้าใจ
 * ค่า value ที่ไม่ใช่ไฟล์ (เช่น ข้อความ) ถือว่า "ไม่ได้แนบไฟล์"
 */
export async function checkUploadedFile(
  value: unknown,
  options: FileCheckOptions = {},
): Promise<FileCheckResult> {
  const { allowedTypes = IMAGE_TYPES, maxBytes = DEFAULT_MAX_FILE_BYTES } = options;

  if (!(value instanceof Blob) || value.size === 0) {
    return { ok: false, error: 'กรุณาแนบไฟล์' };
  }
  if (value.size > maxBytes) {
    return { ok: false, error: `ไฟล์ใหญ่เกิน ${formatMb(maxBytes)} กรุณาย่อรูปหรือแคปหน้าจอใหม่` };
  }

  const head = new Uint8Array(await value.slice(0, SNIFF_BYTES).arrayBuffer());
  const type = detectFileType(head);
  if (!type || !allowedTypes.includes(type)) {
    const names = allowedTypes.map((t) => FILE_EXTENSIONS[t].toUpperCase()).join(', ');
    return { ok: false, error: `รับเฉพาะไฟล์ ${names} กรุณาแนบไฟล์ใหม่` };
  }

  return { ok: true, type, extension: FILE_EXTENSIONS[type], size: value.size };
}

/**
 * สร้างชื่อไฟล์สุ่ม เช่น "2026/12/3f1c...e9.jpg" (แยกโฟลเดอร์ตามปี/เดือน หาไฟล์ง่ายตอนลบข้อมูลเก่า)
 * ห้ามเอาชื่อไฟล์จากลูกค้ามาใช้ในชื่อนี้เด็ดขาด
 */
export function randomFileName(type: AllowedFileType, now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}/${month}/${crypto.randomUUID()}.${FILE_EXTENSIONS[type]}`;
}
