/**
 * ด่านตรวจที่ฟอร์มทุกฟอร์มต้องผ่านก่อนบันทึกข้อมูล (ใช้ใน src/pages/api/* ฝั่งเซิร์ฟเวอร์เท่านั้น)
 *
 *   const result = await guardForm(request, schema, 'FORM_LIMITER');
 *   if (!result.ok) return result.response;   // error หรือ "สำเร็จปลอม" ของช่องดักบอท
 *   // result.data ผ่าน zod แล้ว, result.ipHash ใช้บันทึกแทน IP จริง
 *   return formSuccess('ได้รับข้อมูลแล้ว');
 *
 * ลำดับการตรวจ (ตรวจของถูกก่อน ของแพง/เรียกเน็ตทีหลัง):
 *   1. method = POST และ Origin ตรงกับ SITE_URL (กัน CSRF: เว็บอื่นแอบส่งฟอร์มแทนลูกค้า)
 *   2. rate limit ต่อ IP
 *   3. ขนาดคำขอไม่เกินที่กำหนด
 *   4. ช่องดักบอท "website" ต้องว่าง (ถ้าไม่ว่าง ตอบสำเร็จปลอมๆ แต่ไม่บันทึก)
 *   5. Turnstile (เรียก Cloudflare)
 *   6. zod
 *
 * ตั้งค่าไม่ครบ / ระบบตรวจล่ม = ปฏิเสธคำขอเสมอ (fail closed)
 * ข้อความที่ลูกค้าเห็นเป็นภาษาไทยสุภาพ ไม่บอกรายละเอียดภายใน (กติกาข้อ 10) รายละเอียดอยู่ใน log
 */
import type { z } from 'zod';
import { getLimiter, getSecurityConfig, type SecurityConfig } from './config.server';
import { LIMITS, type LimiterName, type RateLimiter } from './rate-limit';
import {
  TURNSTILE_RESPONSE_FIELD,
  TURNSTILE_TEST_HOSTNAME,
  TURNSTILE_TEST_SECRETS,
  verifyTurnstile,
} from './turnstile';
import { fieldErrorsOf, HONEYPOT_FIELD } from './validate';

/**
 * ขนาดคำขอสูงสุดค่าเริ่มต้น (ฟอร์มข้อความล้วน) ฟอร์มที่แนบไฟล์ให้ส่ง maxBodyBytes เอง
 * 64 KB เผื่อภาษาไทย: ตัวอักษรไทย 1 ตัวส่งในฟอร์มเป็น %E0%B8%81 (9 ไบต์)
 * ข้อความ 2,000 ตัวจึงใช้ ~18 KB ลูกค้าที่พิมพ์ยาวเกินเล็กน้อยจะได้ error รายช่อง ไม่ใช่ error รวม
 */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

export const MESSAGES = {
  method: 'ส่งข้อมูลไม่สำเร็จ กรุณาส่งผ่านฟอร์มบนเว็บไซต์',
  origin: 'ส่งข้อมูลไม่สำเร็จ กรุณารีเฟรชหน้าแล้วส่งผ่านฟอร์มบนเว็บไซต์อีกครั้ง',
  rateLimited: 'ส่งบ่อยเกินไป กรุณารอประมาณ 1 นาทีแล้วลองใหม่',
  tooLarge: 'ข้อมูลหรือไฟล์ใหญ่เกินไป กรุณาลดขนาดแล้วลองใหม่',
  badBody: 'ข้อมูลที่ส่งมาไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง',
  noToken: 'กรุณารอให้ระบบยืนยันว่าคุณไม่ใช่บอทเสร็จก่อน แล้วกดส่งอีกครั้ง',
  turnstileFailed: 'ยืนยันว่าไม่ใช่บอทไม่สำเร็จ กรุณารีเฟรชหน้าแล้วลองใหม่',
  unavailable: 'ระบบตรวจสอบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้งในอีกสักครู่',
  invalid: 'กรุณาตรวจข้อมูลที่กรอกอีกครั้ง',
  success: 'ส่งข้อมูลเรียบร้อยแล้ว ขอบคุณที่ติดต่อเรา',
} as const;

/** รูปแบบคำตอบของ API ฟอร์ม (SafeForm.astro อ่านรูปแบบนี้) */
export interface FormResponseBody {
  ok: boolean;
  message: string;
  fieldErrors?: Record<string, string>;
  /** ถ้ามี SafeForm จะพาไปหน้านี้หลังส่งสำเร็จ (ต้องขึ้นต้นด้วย / เท่านั้น) */
  redirect?: string;
  /**
   * ข้อมูลเพิ่มให้หน้าเว็บใช้ต่อ (SafeForm ส่งต่อใน event "safe-form:success")
   * หน้าที่อ่านค่านี้ต้องตรวจค่าเองก่อนใช้ และใส่ลงหน้าเว็บด้วย textContent/href ที่ตรวจแล้วเท่านั้น
   */
  data?: Record<string, string>;
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export function formSuccess(
  message: string = MESSAGES.success,
  extra: { redirect?: string; data?: Record<string, string> } = {},
): Response {
  const body: FormResponseBody = { ok: true, message, ...extra };
  return new Response(JSON.stringify(body), { status: 200, headers: JSON_HEADERS });
}

export function formError(
  status: number,
  message: string,
  fieldErrors?: Record<string, string>,
  headers: Record<string, string> = {},
): Response {
  const body: FormResponseBody = { ok: false, message, ...(fieldErrors ? { fieldErrors } : {}) };
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

export interface GuardOptions {
  /** ขนาดคำขอสูงสุด (ไบต์) ค่าเริ่มต้น 32 KB */
  maxBodyBytes?: number;
  /** action ที่ตั้งใน TurnstileWidget (ถ้าใส่ จะตรวจว่าตรงกัน) */
  turnstileAction?: string;
  /** ข้อความ "สำเร็จ" ที่ตอบบอทซึ่งกรอกช่องดักบอท ควรเหมือนข้อความสำเร็จจริงของฟอร์มนั้น */
  successMessage?: string;
  /** สำหรับเทสต์: ค่าตั้งค่า (ปกติอ่านจาก env) */
  config?: SecurityConfig;
  /** สำหรับเทสต์: fetch ที่ใช้เรียก siteverify */
  fetchImpl?: typeof fetch;
}

export type GuardResult<T> =
  | { ok: true; data: T; ipHash: string }
  | { ok: false; response: Response };

type FormFields = Record<string, unknown>;

export const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function log(reason: string, detail?: string) {
  // ห้ามใส่ IP หรือข้อมูลลูกค้าใน log
  console.warn(`[form-guard] blocked: ${reason}${detail ? ` (${detail})` : ''}`);
}

/** SHA-256 ของ (IP + IP_HASH_SALT) เป็นเลขฐาน 16 ใช้แทน IP จริงทั้งใน rate limit และฐานข้อมูล */
export async function hashIp(ip: string, salt: string): Promise<string> {
  const bytes = new TextEncoder().encode(ip + salt);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** อ่าน body ทีละส่วน หยุดทันทีถ้าเกิน max (ไม่เชื่อ Content-Length อย่างเดียว) คืน null ถ้าเกิน */
export async function readBodyLimited(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** แปลง body เป็น object: ฟอร์ม (urlencoded / multipart) หรือ JSON คืน null ถ้ารูปแบบไม่รองรับ/เสีย */
export async function parseBody(bytes: Uint8Array, contentType: string): Promise<FormFields | null> {
  const type = contentType.split(';')[0].trim().toLowerCase();
  try {
    if (type === 'application/x-www-form-urlencoded' || type === 'multipart/form-data') {
      const form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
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
    if (type === 'application/json') {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as FormFields) : null;
    }
  } catch {
    return null;
  }
  return null;
}

function isFilled(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isFilled);
  if (typeof value === 'string') return value.trim().length > 0;
  if (value instanceof Blob) return value.size > 0;
  return value !== undefined && value !== null && value !== false;
}

export async function guardForm<S extends z.ZodType>(
  request: Request,
  schema: S,
  limiter: LimiterName | RateLimiter | null,
  options: GuardOptions = {},
): Promise<GuardResult<z.output<S>>> {
  const config = options.config ?? getSecurityConfig();
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const fail = (response: Response): GuardResult<z.output<S>> => ({ ok: false, response });

  const requestUrl = new URL(request.url);
  // ทดสอบในเครื่อง (npm run dev หรือ npm run preview ที่ localhost) ผ่อนเรื่องโดเมนให้
  const isLocal = config.isDev || LOCAL_HOSTNAMES.has(requestUrl.hostname);

  // ---- 1. method + Origin (กัน CSRF) ----
  if (request.method !== 'POST') {
    log('method', request.method);
    return fail(formError(405, MESSAGES.method, undefined, { Allow: 'POST' }));
  }

  if (!config.siteOrigin && !isLocal) {
    console.error('[form-guard] SITE_URL is not set: rejecting all form submissions');
    return fail(formError(503, MESSAGES.unavailable));
  }
  if (!config.turnstileSecret || !config.ipHashSalt) {
    console.error('[form-guard] TURNSTILE_SECRET_KEY or IP_HASH_SALT is not set');
    return fail(formError(503, MESSAGES.unavailable));
  }
  if (!isLocal && TURNSTILE_TEST_SECRETS.has(config.turnstileSecret)) {
    console.error('[form-guard] Turnstile TEST secret is used on the live site: rejecting');
    return fail(formError(503, MESSAGES.unavailable));
  }

  const allowedOrigins = new Set<string>();
  if (config.siteOrigin) allowedOrigins.add(config.siteOrigin);
  if (isLocal) allowedOrigins.add(requestUrl.origin);

  const origin = request.headers.get('Origin');
  if (!origin || !allowedOrigins.has(origin)) {
    log('origin', origin ?? '(none)');
    return fail(formError(403, MESSAGES.origin));
  }

  // ---- 2. rate limit ต่อ IP ----
  const ip = request.headers.get('CF-Connecting-IP')?.trim() || (isLocal ? '127.0.0.1' : 'unknown');
  const ipHash = await hashIp(ip, config.ipHashSalt);

  const resolved = typeof limiter === 'string' ? getLimiter(limiter) : limiter;
  if (!resolved) {
    console.error(`[form-guard] rate limiter ${String(limiter)} is not configured`);
    return fail(formError(503, MESSAGES.unavailable));
  }
  let allowed: boolean;
  try {
    // key = แฮชของ IP (จาก CF-Connecting-IP) ไม่ส่ง IP จริงไปเก็บที่ไหน
    ({ success: allowed } = await resolved.limit({ key: ipHash }));
  } catch (error) {
    console.error('[form-guard] rate limiter error:', error instanceof Error ? error.message : error);
    return fail(formError(503, MESSAGES.unavailable));
  }
  if (!allowed) {
    log('rate limit');
    const period = typeof limiter === 'string' ? LIMITS[limiter].period : 60;
    return fail(formError(429, MESSAGES.rateLimited, undefined, { 'Retry-After': String(period) }));
  }

  // ---- 3. ขนาดคำขอ ----
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    log('too large', `content-length ${declared}`);
    return fail(formError(400, MESSAGES.tooLarge));
  }
  const bytes = await readBodyLimited(request, maxBodyBytes);
  if (!bytes) {
    log('too large', 'stream');
    return fail(formError(400, MESSAGES.tooLarge));
  }
  const fields = await parseBody(bytes, request.headers.get('Content-Type') ?? '');
  if (!fields) {
    log('bad body');
    return fail(formError(400, MESSAGES.badBody));
  }

  // ---- 4. ช่องดักบอท ----
  if (isFilled(fields[HONEYPOT_FIELD])) {
    // ตอบเหมือนสำเร็จ บอทจะได้ไม่รู้ว่าโดนจับ แต่ไม่บันทึกอะไรเลย
    log('honeypot');
    return fail(formSuccess(options.successMessage ?? MESSAGES.success));
  }

  // ---- 5. Turnstile ----
  const token = fields[TURNSTILE_RESPONSE_FIELD];
  const expectedHostnames = new Set<string>();
  if (config.siteOrigin) expectedHostnames.add(new URL(config.siteOrigin).hostname);
  if (isLocal) {
    expectedHostnames.add(requestUrl.hostname);
    for (const host of LOCAL_HOSTNAMES) expectedHostnames.add(host);
    // secret ทดสอบของ Cloudflare ตอบ hostname เป็น example.com เสมอ
    if (TURNSTILE_TEST_SECRETS.has(config.turnstileSecret)) expectedHostnames.add(TURNSTILE_TEST_HOSTNAME);
  }
  const turnstile = await verifyTurnstile({
    token: typeof token === 'string' ? token : null,
    secret: config.turnstileSecret,
    remoteIp: ip === 'unknown' ? null : ip,
    expectedHostnames: [...expectedHostnames],
    expectedAction: options.turnstileAction,
    fetchImpl: options.fetchImpl,
  });
  if (!turnstile.ok) {
    log(`turnstile ${turnstile.reason}`, turnstile.detail);
    if (turnstile.reason === 'missing') return fail(formError(400, MESSAGES.noToken));
    if (turnstile.reason === 'unavailable') return fail(formError(503, MESSAGES.unavailable));
    return fail(formError(403, MESSAGES.turnstileFailed));
  }

  // ---- 6. zod ----
  const { [HONEYPOT_FIELD]: _honeypot, [TURNSTILE_RESPONSE_FIELD]: _token, ...input } = fields;
  const parsed = await schema.safeParseAsync(input);
  if (!parsed.success) {
    log('validation', Object.keys(fieldErrorsOf(parsed.error)).join(','));
    return fail(formError(400, MESSAGES.invalid, fieldErrorsOf(parsed.error)));
  }

  return { ok: true, data: parsed.data, ipHash };
}
