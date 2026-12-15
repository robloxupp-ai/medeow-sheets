/**
 * ============================================================================
 *  ใช้ฝั่งเซิร์ฟเวอร์เท่านั้น (อ่าน UNSUBSCRIBE_SECRET จาก cloudflare:workers) ห้าม import ใน <script> ของหน้าเว็บ
 * ============================================================================
 *
 * ลิงก์ยกเลิกรับข่าวสาร /unsubscribe?id=<รหัสแถว free_signups>&t=<โทเคน>
 *
 * - โทเคน = HMAC-SHA256 ของ "unsubscribe:v1:<id>" ด้วย UNSUBSCRIBE_SECRET (base64url 43 ตัว)
 *   คนที่ไม่มี secret สร้างโทเคนของแถวอื่นเองไม่ได้ จึงยกเลิกแทนคนอื่นไม่ได้
 * - ใส่รหัสแถว (uuid) ใน URL ไม่ใส่อีเมล ลิงก์จึงไม่เปิดเผยข้อมูลส่วนตัว
 * - ลิงก์ไม่มีวันหมดอายุ (ลิงก์ในอีเมลเก่าต้องกดได้เสมอ) ถ้าเปลี่ยน UNSUBSCRIBE_SECRET ลิงก์เก่าทั้งหมดจะใช้ไม่ได้
 * - ตรวจโทเคนด้วย crypto.subtle.verify (เทียบแบบใช้เวลาคงที่ ไม่รั่วข้อมูลผ่านเวลาที่ใช้ตรวจ)
 *
 * หลังบ้าน (งานที่ 15) ใช้ createUnsubscribeUrl(signup.id) สร้างลิงก์ใส่ท้ายอีเมลข่าวสาร
 */
import { env } from 'cloudflare:workers';

const TOKEN_PREFIX = 'unsubscribe:v1:';

/** secret ต้องยาวอย่างน้อยเท่านี้ (สุ่ม 32 ไบต์แล้วแปลงเป็นข้อความ ยาวเกินนี้อยู่แล้ว) */
export const UNSUBSCRIBE_SECRET_MIN_LENGTH = 32;

/** รหัสแถว free_signups (uuid) */
export const SIGNUP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** HMAC-SHA256 = 32 ไบต์ = base64url 43 ตัว (ไม่มี =) */
export const UNSUBSCRIBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!UNSUBSCRIBE_TOKEN_PATTERN.test(value)) return null;
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=');
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function assertSecret(secret: string): void {
  if (secret.length < UNSUBSCRIBE_SECRET_MIN_LENGTH) {
    throw new Error('unsubscribe: UNSUBSCRIBE_SECRET is not set or too short');
  }
}

async function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/** อ่าน UNSUBSCRIBE_SECRET (Secret ของ Worker / .env ในเครื่อง) คืน null ถ้ายังไม่ได้ตั้งหรือสั้นเกินไป */
export function getUnsubscribeSecret(): string | null {
  const values = env as unknown as Record<string, unknown>;
  const raw = typeof values.UNSUBSCRIBE_SECRET === 'string' ? values.UNSUBSCRIBE_SECRET.trim() : '';
  return raw.length >= UNSUBSCRIBE_SECRET_MIN_LENGTH ? raw : null;
}

/** สร้างโทเคนของรหัสแถว (โยน error ถ้ารหัสแถวผิดรูปแบบ หรือ secret สั้นเกินไป) */
export async function createUnsubscribeToken(signupId: string, secret: string): Promise<string> {
  assertSecret(secret);
  if (!SIGNUP_ID_PATTERN.test(signupId)) throw new Error('unsubscribe: invalid signup id');
  const key = await hmacKey(secret, 'sign');
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(TOKEN_PREFIX + signupId.toLowerCase()));
  return toBase64Url(new Uint8Array(signature));
}

/** ตรวจว่าโทเคนเป็นของรหัสแถวนี้จริง ค่าผิดรูปแบบหรือโทเคนปลอม = false (โยน error เฉพาะตอน secret ไม่พร้อม) */
export async function verifyUnsubscribeToken(signupId: string, token: string, secret: string): Promise<boolean> {
  assertSecret(secret);
  if (!SIGNUP_ID_PATTERN.test(signupId)) return false;
  const signature = fromBase64Url(token);
  if (!signature || signature.byteLength !== 32) return false;
  const key = await hmacKey(secret, 'verify');
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(TOKEN_PREFIX + signupId.toLowerCase()));
}

export interface UnsubscribeUrlOptions {
  /** ที่อยู่เว็บ เช่น https://example.com ค่าเริ่มต้น = SITE_URL ที่ฝังตอน build */
  baseUrl?: string;
  /** สำหรับเทสต์ ค่าเริ่มต้น = UNSUBSCRIBE_SECRET */
  secret?: string;
}

/**
 * ลิงก์ยกเลิกรับข่าวสารแบบเต็ม (ใช้ในหลังบ้าน งานที่ 15)
 *   const url = await createUnsubscribeUrl(signup.id);
 * โยน error ถ้ายังไม่ได้ตั้ง UNSUBSCRIBE_SECRET หรือ SITE_URL (ไม่สร้างลิงก์ที่ใช้ไม่ได้ออกไป)
 */
export async function createUnsubscribeUrl(signupId: string, options: UnsubscribeUrlOptions = {}): Promise<string> {
  const secret = options.secret ?? getUnsubscribeSecret();
  if (!secret) throw new Error('unsubscribe: UNSUBSCRIBE_SECRET is not set or too short');

  const base = options.baseUrl ?? import.meta.env.SITE;
  if (!base) throw new Error('unsubscribe: SITE_URL is not set');

  const url = new URL('/unsubscribe', base);
  url.searchParams.set('id', signupId.toLowerCase());
  url.searchParams.set('t', await createUnsubscribeToken(signupId, secret));
  return url.href;
}
