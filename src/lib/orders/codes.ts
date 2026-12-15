/**
 * รหัสออร์เดอร์ โทเคนลับ และยอดเงินที่มีเศษสตางค์ (ไม่มีค่าลับ ไม่ผูกกับ runtime ใด ใช้ในเทสต์ได้)
 *
 * - รหัสออร์เดอร์ (เช่น MS-7K3Q9) ไม่ใช่ความลับ ลูกค้าจดไว้/บอกร้านได้
 *   การเปิดหน้าจ่ายเงิน/หน้าขอบคุณต้องมี "โทเคนลับ" ใน URL ด้วยเสมอ (เดา code อย่างเดียวเปิดไม่ได้)
 * - โทเคนเก็บในฐานข้อมูลเป็นแฮช SHA-256 เท่านั้น ถ้าฐานข้อมูลหลุด ก็เอาแฮชมาเปิดหน้าลูกค้าไม่ได้
 * - ทุกค่าสุ่มใช้ crypto.getRandomValues (ห้ามใช้ Math.random)
 */

/** ตัวอักษรที่อ่านง่าย ไม่มี 0/O 1/I/L และ U (ตรงกับ CHECK ของตาราง orders) */
export const ORDER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ORDER_CODE_LENGTH = 5;
export const ORDER_CODE_PATTERN = /^MS-[2-9A-HJKMNP-TV-Z]{5}$/;

/** โทเคน 32 ไบต์ (256 บิต) เข้ารหัส base64url ได้ 43 ตัวอักษร */
const TOKEN_BYTES = 32;
export const ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type RandomFill = (bytes: Uint8Array) => Uint8Array;
const defaultFill: RandomFill = (bytes) => crypto.getRandomValues(bytes);

/** สุ่มตัวเลข 0..max-1 แบบไม่เอียง (ทิ้งไบต์ที่เกินช่วงที่หารลงตัว) */
export function randomInt(max: number, fill: RandomFill = defaultFill): number {
  if (!Number.isInteger(max) || max < 1 || max > 256) throw new Error('randomInt: max must be 1..256');
  const limit = 256 - (256 % max);
  const byte = new Uint8Array(1);
  for (;;) {
    fill(byte);
    if (byte[0] < limit) return byte[0] % max;
  }
}

/** รหัสออร์เดอร์ใหม่ เช่น MS-7K3Q9 (ถ้าชนกับที่มีอยู่ ให้สุ่มใหม่ ฐานข้อมูลมี unique กันไว้) */
export function generateOrderCode(fill: RandomFill = defaultFill): string {
  let code = 'MS-';
  for (let i = 0; i < ORDER_CODE_LENGTH; i += 1) {
    code += ORDER_CODE_ALPHABET[randomInt(ORDER_CODE_ALPHABET.length, fill)];
  }
  return code;
}

/** แปลงรหัสที่ลูกค้าพิมพ์ให้เป็นรูปมาตรฐาน: ตัวใหญ่ ตัดช่องว่าง เติม MS- ให้ถ้าพิมพ์มาแค่ 5 ตัว */
export function normalizeOrderCode(value: string): string {
  const compact = value.normalize('NFKC').toUpperCase().replace(/[\s\u200B\uFEFF]+/g, '');
  if (/^[2-9A-Z]{5}$/.test(compact)) return `MS-${compact}`;
  return compact.replace(/^MS(?=[2-9A-Z]{5}$)/, 'MS-');
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** โทเคนลับสำหรับเปิดหน้าจ่ายเงิน/แนบสลิป/หน้าขอบคุณของออร์เดอร์นั้น */
export function generateAccessToken(fill: RandomFill = defaultFill): string {
  return toBase64Url(fill(new Uint8Array(TOKEN_BYTES)));
}

/** SHA-256 ของโทเคน (hex 64 ตัว) เก็บค่านี้ในคอลัมน์ access_token_hash */
export async function hashAccessToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** เทียบข้อความแบบใช้เวลาเท่ากันทุกครั้ง (กันเดาทีละตัวอักษรจากเวลาที่ใช้ตอบ) */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/** ตรวจว่าโทเคนที่ลูกค้าส่งมา ตรงกับแฮชที่เก็บไว้หรือไม่ (โทเคนผิดรูป = ไม่ตรง) */
export async function verifyAccessToken(token: unknown, storedHash: string): Promise<boolean> {
  if (typeof token !== 'string' || !ACCESS_TOKEN_PATTERN.test(token)) return false;
  return constantTimeEqual(await hashAccessToken(token), storedHash);
}

/** เศษสตางค์ที่บวกเพิ่ม 1–99 */
export const MIN_EXTRA_SATANG = 1;
export const MAX_EXTRA_SATANG = 99;

/**
 * เลือกยอดโอน = ราคา + เศษสตางค์ 1–99 ที่ยังไม่มีออร์เดอร์ค้างใช้อยู่
 * ทำให้เจ้าของร้านจับคู่เงินเข้ากับออร์เดอร์ได้จากยอดเงินอย่างเดียว
 * คืน null ถ้าเศษทั้ง 99 แบบถูกใช้หมดแล้ว (มีออร์เดอร์ค้างราคาเดียวกันเยอะมาก)
 *
 * @param taken ยอด (สตางค์) ของออร์เดอร์ที่ยังค้างอยู่ (รอโอน / รอตรวจสลิป)
 */
export function pickUniqueAmount(
  priceSatang: number,
  taken: Iterable<number>,
  fill: RandomFill = defaultFill,
): number | null {
  const used = new Set(taken);
  const free: number[] = [];
  for (let extra = MIN_EXTRA_SATANG; extra <= MAX_EXTRA_SATANG; extra += 1) {
    const amount = priceSatang + extra;
    if (!used.has(amount)) free.push(amount);
  }
  if (free.length === 0) return null;
  return free[randomInt(free.length, fill)];
}
