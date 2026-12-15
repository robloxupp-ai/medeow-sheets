/**
 * ตัวเลือกและขีดจำกัดของฟอร์มขอใบเสนอราคา (หน้า /services และ POST /api/quotes ใช้ร่วมกัน)
 * ไฟล์นี้ไม่มีค่าลับ import ได้ทั้งหน้าเว็บและฝั่งเซิร์ฟเวอร์
 */
import { XLSX_TYPE, type AllowedFileType } from '../security/files';

/** ทำบ่อยแค่ไหน: key ส่งมากับฟอร์ม, label เก็บลงฐานข้อมูล (คอลัมน์ frequency) ให้แอดมินอ่านง่าย */
export const FREQUENCY_OPTIONS = [
  { value: 'daily', label: 'ทุกวัน' },
  { value: 'weekly', label: 'ทุกสัปดาห์' },
  { value: 'monthly', label: 'ทุกเดือน' },
  { value: 'occasionally', label: 'นานๆ ครั้ง' },
  { value: 'once', label: 'ครั้งเดียว' },
] as const;

/** โปรแกรมที่ใช้ ต้องตรงกับ check (tool in ...) ของตาราง quote_requests */
export const TOOL_OPTIONS = [
  { value: 'google_sheets', label: 'Google Sheets' },
  { value: 'excel', label: 'Excel' },
  { value: 'other', label: 'อื่นๆ' },
] as const;

export type FrequencyKey = (typeof FREQUENCY_OPTIONS)[number]['value'];
export type ToolKey = (typeof TOOL_OPTIONS)[number]['value'];

/** ไฟล์แนบ: ไม่เกิน 10 MB (เท่ากับ file_size_limit ของ bucket quote-files) */
export const QUOTE_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** ชนิดไฟล์แนบที่รับ (ต้องอยู่ใน allowed_mime_types ของ bucket quote-files) */
export const QUOTE_FILE_TYPES: readonly AllowedFileType[] = [
  XLSX_TYPE,
  'text/csv',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
];

/** ค่า accept ของช่องแนบไฟล์ (ช่วยกรองในหน้าเลือกไฟล์เท่านั้น เซิร์ฟเวอร์ตรวจเนื้อไฟล์จริงอีกชั้น) */
export const QUOTE_FILE_ACCEPT = [
  '.xlsx',
  '.csv',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  XLSX_TYPE,
  'text/csv',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
].join(',');

/** ชั่วโมงต่อครั้ง (คอลัมน์ hours_each numeric(6,2) ฐานข้อมูลยอมถึง 1000 แต่ในฟอร์มจำกัดที่สมเหตุสมผล) */
export const HOURS_MAX = 100;

/** วันที่ต้องการงาน: ตั้งแต่วันนี้ถึงไม่เกิน 1 ปีข้างหน้า */
export const DEADLINE_MAX_DAYS = 365;

/** ส่งคำขอได้ไม่เกินกี่ครั้งต่อเครือข่าย (IP) ใน 24 ชั่วโมง กันคนส่งไฟล์รัวๆ จนพื้นที่เก็บไฟล์เต็ม */
export const MAX_QUOTES_PER_IP_PER_DAY = 5;

/** ข้อความเมื่อส่งสำเร็จ (ใช้ตอบทั้งคนจริงและบอทที่ติดช่องดักบอท บอทจะได้แยกไม่ออก) */
export const QUOTE_SUCCESS_MESSAGE =
  'ได้รับคำขอแล้ว ร้านจะตอบกลับพร้อมใบเสนอราคาทางอีเมลภายใน 1–2 วัน (ถ้าไม่เห็นอีเมล ลองดูในโฟลเดอร์สแปม)';
