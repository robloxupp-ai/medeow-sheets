/**
 * ตรวจไฟล์ที่ลูกค้าอัปโหลด (สลิปโอนเงิน, ไฟล์ตัวอย่างในฟอร์มขอใบเสนอราคา)
 *
 * - ดูชนิดไฟล์จาก "เนื้อไฟล์จริง" ไม่เชื่อนามสกุลหรือ Content-Type ที่เบราว์เซอร์บอก
 *   เพราะเปลี่ยนชื่อ virus.exe เป็น slip.jpg ได้ง่ายๆ
 *     JPEG / PNG / WebP / PDF  ดูจากไบต์แรก (magic bytes)
 *     XLSX                     ไบต์แรกเป็น ZIP + รายชื่อไฟล์ข้างในต้องมีโครงของ Excel (ไม่รับไฟล์ที่มีมาโคร)
 *     CSV                      ไม่มี magic bytes จึงดู "นามสกุล .csv + เนื้อไฟล์เป็นข้อความล้วน" ทั้งไฟล์
 * - จำกัดขนาด (ค่าเริ่มต้น 5 MB)
 * - ตั้งชื่อไฟล์ใหม่แบบสุ่มทุกครั้ง ห้ามใช้ชื่อไฟล์จากลูกค้า (กันชื่อแปลกๆ เช่น ../../ หรือชื่อซ้ำทับไฟล์อื่น)
 *   นามสกุลของชื่อใหม่มาจากชนิดที่ตรวจได้จริง ไม่ใช่จากชื่อเดิม
 * ไฟล์เก็บใน bucket ส่วนตัวเท่านั้น และเปิดดูผ่าน signed URL อายุสั้น (กติกาข้อ 8)
 */

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type AllowedFileType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'application/pdf'
  | typeof XLSX_TYPE
  | 'text/csv';

export const FILE_EXTENSIONS: Readonly<Record<AllowedFileType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  [XLSX_TYPE]: 'xlsx',
  'text/csv': 'csv',
};

/** ชนิดรูปที่รับเป็นสลิป */
export const IMAGE_TYPES: readonly AllowedFileType[] = ['image/jpeg', 'image/png', 'image/webp'];

export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;

/** จำนวนไบต์แรกที่ต้องอ่านเพื่อดูชนิดไฟล์ */
const SNIFF_BYTES = 16;

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]; // "PK\x03\x04"

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

/**
 * ดูชนิดไฟล์จากไบต์แรก คืน null ถ้าไม่ใช่ชนิดที่รู้จัก
 * (XLSX/CSV ดูจากไบต์แรกอย่างเดียวไม่พอ ตรวจต่อใน checkUploadedFile)
 */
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

/* ---------------------------------------------------------------------------
 * XLSX: ไฟล์ ZIP ที่ข้างในมี [Content_Types].xml และ xl/workbook.xml
 * อ่านแค่ "สารบัญ" ของ ZIP (central directory) ท้ายไฟล์ ไม่แตกไฟล์ (เร็ว และไม่เสี่ยง zip bomb)
 * ------------------------------------------------------------------------- */

const EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06];
const CENTRAL_SIGNATURE = [0x50, 0x4b, 0x01, 0x02];
const EOCD_MIN_SIZE = 22;
const MAX_ZIP_COMMENT = 0xffff;
/** ไฟล์ Excel จริงมีไม่กี่สิบถึงไม่กี่ร้อยไฟล์ข้างใน */
const MAX_ZIP_ENTRIES = 5000;
const MAX_CENTRAL_DIRECTORY_BYTES = 2 * 1024 * 1024;

type XlsxCheck = 'ok' | 'macro' | 'invalid';

/** รายชื่อไฟล์ใน ZIP คืน null ถ้าโครงสร้าง ZIP ผิด/แปลก */
async function listZipEntries(file: Blob): Promise<string[] | null> {
  const tailSize = Math.min(file.size, EOCD_MIN_SIZE + MAX_ZIP_COMMENT);
  const tail = new Uint8Array(await file.slice(file.size - tailSize).arrayBuffer());

  // หา "End of central directory" จากท้ายไฟล์ย้อนขึ้นมา
  let eocd = -1;
  for (let i = tail.length - EOCD_MIN_SIZE; i >= 0; i--) {
    if (startsWith(tail, EOCD_SIGNATURE, i)) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;

  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const entryCount = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  // ค่า 0xFFFF/0xFFFFFFFF = ZIP64 (ไฟล์ใหญ่มาก) Excel ขนาดไม่กี่ MB ไม่ใช้ ถือว่าแปลก
  if (entryCount === 0 || entryCount === 0xffff || entryCount > MAX_ZIP_ENTRIES) return null;
  if (directorySize > MAX_CENTRAL_DIRECTORY_BYTES || directoryOffset === 0xffffffff) return null;
  if (directoryOffset + directorySize > file.size) return null;

  const directory = new Uint8Array(
    await file.slice(directoryOffset, directoryOffset + directorySize).arrayBuffer(),
  );
  const dir = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const decoder = new TextDecoder();
  const names: string[] = [];
  let p = 0;
  for (let n = 0; n < entryCount; n++) {
    if (p + 46 > directory.length || !startsWith(directory, CENTRAL_SIGNATURE, p)) return null;
    const nameLength = dir.getUint16(p + 28, true);
    const extraLength = dir.getUint16(p + 30, true);
    const commentLength = dir.getUint16(p + 32, true);
    const nameEnd = p + 46 + nameLength;
    if (nameEnd > directory.length) return null;
    names.push(decoder.decode(directory.subarray(p + 46, nameEnd)));
    p = nameEnd + extraLength + commentLength;
  }
  return names;
}

async function checkXlsx(file: Blob): Promise<XlsxCheck> {
  const names = await listZipEntries(file);
  if (!names) return 'invalid';
  const lower = new Set(names.map((name) => name.toLowerCase()));
  if (!lower.has('[content_types].xml') || !lower.has('xl/workbook.xml')) return 'invalid';
  // ไฟล์ .xlsm (มีมาโคร VBA) ที่เปลี่ยนนามสกุลเป็น .xlsx
  if ([...lower].some((name) => name.endsWith('vbaproject.bin'))) return 'macro';
  return 'ok';
}

/* ---------------------------------------------------------------------------
 * CSV: นามสกุล .csv + ทั้งไฟล์เป็นข้อความ (UTF-8 หรือภาษาไทยแบบ Windows-874 ที่ Excel บันทึก)
 * ------------------------------------------------------------------------- */

type CsvCheck = 'ok' | 'not_text' | 'encoding' | 'empty';

// อักขระควบคุมที่ไม่ควรมีในไฟล์ข้อความ (อนุญาตแท็บ ขึ้นบรรทัด)
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function decodeText(bytes: Uint8Array): string | null {
  for (const encoding of ['utf-8', 'windows-874']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // ถอดรหัสไม่ได้ หรือระบบไม่รองรับ encoding นี้ ลองตัวถัดไป
    }
  }
  return null;
}

async function checkCsv(file: Blob): Promise<CsvCheck> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // ไฟล์ไบนารี (โปรแกรม, รูป, zip) แทบทุกชนิดมีไบต์ 0 อยู่ข้างใน
  if (bytes.includes(0)) return 'not_text';
  const text = decodeText(bytes);
  if (text === null) return 'encoding';
  if (CONTROL_CHARACTERS.test(text)) return 'not_text';
  // HTML/SVG/XML ที่ตั้งชื่อเป็น .csv (กันเบราว์เซอร์เดาชนิดไฟล์ผิดตอนเปิดดู)
  if (/^\s*</.test(text)) return 'not_text';
  if (!text.trim()) return 'empty';
  return 'ok';
}

function fileNameOf(value: Blob): string {
  return typeof File !== 'undefined' && value instanceof File ? value.name : '';
}

/* ------------------------------------------------------------------------- */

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
    return { ok: false, error: `ไฟล์ใหญ่เกิน ${formatMb(maxBytes)} กรุณาลดขนาดไฟล์แล้วแนบใหม่` };
  }

  const names = allowedTypes.map((t) => FILE_EXTENSIONS[t].toUpperCase()).join(', ');
  const wrongType: FileCheckResult = { ok: false, error: `รับเฉพาะไฟล์ ${names} กรุณาแนบไฟล์ใหม่` };
  const accept = (type: AllowedFileType): FileCheckResult => ({
    ok: true,
    type,
    extension: FILE_EXTENSIONS[type],
    size: value.size,
  });

  const head = new Uint8Array(await value.slice(0, SNIFF_BYTES).arrayBuffer());

  // 1) ชนิดที่ดูจากไบต์แรกได้เลย
  const detected = detectFileType(head);
  if (detected) return allowedTypes.includes(detected) ? accept(detected) : wrongType;

  // 2) ZIP → ต้องเป็น Excel (.xlsx) จริง
  if (startsWith(head, ZIP_SIGNATURE)) {
    if (!allowedTypes.includes(XLSX_TYPE)) return wrongType;
    const xlsx = await checkXlsx(value);
    if (xlsx === 'ok') return accept(XLSX_TYPE);
    if (xlsx === 'macro') {
      return { ok: false, error: 'ไม่รับไฟล์ Excel ที่มีมาโคร กรุณาบันทึกเป็น .xlsx แบบไม่มีมาโครแล้วแนบใหม่' };
    }
    return wrongType;
  }

  // 3) CSV: ไม่มี magic bytes ดูจากนามสกุล + เนื้อไฟล์ต้องเป็นข้อความล้วน
  if (allowedTypes.includes('text/csv') && /\.csv$/i.test(fileNameOf(value).trim())) {
    const csv = await checkCsv(value);
    if (csv === 'ok') return accept('text/csv');
    if (csv === 'encoding') {
      return {
        ok: false,
        error: 'อ่านไฟล์ CSV ไม่ได้ กรุณาบันทึกเป็น "CSV UTF-8" (ใน Excel: บันทึกเป็น > CSV UTF-8) แล้วแนบใหม่',
      };
    }
    if (csv === 'empty') return { ok: false, error: 'ไฟล์ CSV ว่างเปล่า กรุณาแนบไฟล์ที่มีข้อมูล' };
    return wrongType;
  }

  return wrongType;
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
