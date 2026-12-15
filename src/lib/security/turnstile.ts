/**
 * ตรวจโทเคน Cloudflare Turnstile ฝั่งเซิร์ฟเวอร์ (siteverify)
 *
 * เอกสาร: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 * - โทเคนยาวไม่เกิน 2048 ตัว ใช้ได้ครั้งเดียว อายุ 300 วินาที
 * - ต้องตรวจฝั่งเซิร์ฟเวอร์ทุกครั้ง (โทเคนปลอมได้ถ้าไม่ตรวจ)
 * - ตรวจ hostname ที่ได้กลับมาว่าตรงกับเว็บเรา (กันคนเอาโทเคนจากเว็บอื่นที่ใช้ widget เดียวกันมาใช้)
 *
 * ไฟล์นี้ไม่อ่านค่าลับเอง ผู้เรียก (guard.ts) ส่ง secret มาให้
 */

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_RESPONSE_FIELD = 'cf-turnstile-response';
export const TURNSTILE_TOKEN_MAX_LENGTH = 2048;
export const SITEVERIFY_TIMEOUT_MS = 5_000;

/** secret ทดสอบของ Cloudflare (ผ่านเสมอ) siteverify จะตอบ hostname เป็น example.com ทุกครั้ง */
export const TURNSTILE_TEST_SECRETS = new Set([
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
]);
export const TURNSTILE_TEST_HOSTNAME = 'example.com';

export interface VerifyTurnstileInput {
  token: string | null | undefined;
  secret: string;
  /** IP ของผู้ใช้ (จาก CF-Connecting-IP) ส่งไปช่วยให้ Cloudflare ตรวจแม่นขึ้น */
  remoteIp?: string | null;
  /** hostname ที่ยอมรับ เช่น ['medeow-sheets.roblox-upp.workers.dev'] */
  expectedHostnames: readonly string[];
  /** ถ้าใส่ จะตรวจว่า action ตรงกับที่ widget ตั้งไว้ */
  expectedAction?: string;
  /** สำหรับเทสต์ ปกติใช้ fetch ของระบบ */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type TurnstileResult =
  | { ok: true }
  /** missing = ไม่มีโทเคน, invalid = โทเคนไม่ผ่าน/หมดอายุ/ใช้ซ้ำ/hostname ไม่ตรง, unavailable = siteverify ล่มหรือช้า */
  | { ok: false; reason: 'missing' | 'invalid' | 'unavailable'; detail: string };

interface SiteverifyResponse {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
  'error-codes'?: unknown;
}

/** error-codes ที่แปลว่าปัญหาอยู่ฝั่งเรา/ฝั่ง Cloudflare ไม่ใช่ฝั่งลูกค้า */
const SERVER_SIDE_ERRORS = new Set([
  'missing-input-secret',
  'invalid-input-secret',
  'bad-request',
  'internal-error',
]);

export async function verifyTurnstile(input: VerifyTurnstileInput): Promise<TurnstileResult> {
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (!token) return { ok: false, reason: 'missing', detail: 'no token' };
  if (token.length > TURNSTILE_TOKEN_MAX_LENGTH) {
    return { ok: false, reason: 'invalid', detail: 'token too long' };
  }
  if (!input.secret) {
    // ตั้งค่าไม่ครบ = ปฏิเสธ (fail closed)
    return { ok: false, reason: 'unavailable', detail: 'secret not configured' };
  }

  const body = new URLSearchParams({ secret: input.secret, response: token });
  if (input.remoteIp) body.set('remoteip', input.remoteIp);
  body.set('idempotency_key', crypto.randomUUID());

  const doFetch = input.fetchImpl ?? fetch;
  let data: SiteverifyResponse;
  try {
    const response = await doFetch(SITEVERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(input.timeoutMs ?? SITEVERIFY_TIMEOUT_MS),
    });
    if (!response.ok) {
      return { ok: false, reason: 'unavailable', detail: `siteverify http ${response.status}` };
    }
    data = (await response.json()) as SiteverifyResponse;
  } catch (error) {
    // ล่ม / หมดเวลา 5 วินาที / ตอบไม่ใช่ JSON → ปฏิเสธคำขอ (fail closed)
    const name = error instanceof Error ? error.name : 'unknown';
    return { ok: false, reason: 'unavailable', detail: `siteverify error: ${name}` };
  }

  const errorCodes = Array.isArray(data['error-codes'])
    ? data['error-codes'].filter((code): code is string => typeof code === 'string')
    : [];

  if (data.success !== true) {
    if (errorCodes.some((code) => SERVER_SIDE_ERRORS.has(code))) {
      return { ok: false, reason: 'unavailable', detail: `siteverify: ${errorCodes.join(',')}` };
    }
    return { ok: false, reason: 'invalid', detail: `siteverify: ${errorCodes.join(',') || 'failed'}` };
  }

  const hostname = typeof data.hostname === 'string' ? data.hostname.toLowerCase() : '';
  const allowed = input.expectedHostnames.map((h) => h.toLowerCase());
  if (!hostname || !allowed.includes(hostname)) {
    return { ok: false, reason: 'invalid', detail: `hostname mismatch: ${hostname || '(none)'}` };
  }

  // secret ทดสอบไม่ส่ง action กลับมา จึงตรวจ action เฉพาะตอนที่ Cloudflare ส่งมา
  if (input.expectedAction && typeof data.action === 'string' && data.action !== input.expectedAction) {
    return { ok: false, reason: 'invalid', detail: `action mismatch: ${data.action}` };
  }

  return { ok: true };
}
