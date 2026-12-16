/**
 * ด่านตรวจคำขอของหลังบ้าน (ใช้ฝั่งเซิร์ฟเวอร์เท่านั้น)
 *
 * - isAllowedAdminMethod / isSameOrigin: middleware ใช้กับทุกคำขอใต้ /admin และ /api/admin
 *   API ที่เปลี่ยนข้อมูลต้องเป็น POST และ Origin ต้องเป็นเว็บเราเอง (กัน CSRF: เว็บอื่นแอบส่งคำขอ
 *   ไปพร้อม cookie ของแอดมิน)
 * - guardAdminForm: ด่านของฟอร์มหลังบ้าน (ล็อกอิน, รหัส 6 หลัก, ฟอร์มในงานถัดไป)
 *   POST + Origin → ADMIN_LIMITER → ขนาดคำขอ → zod
 *   (Turnstile ตรวจเฉพาะฟอร์มล็อกอิน ที่ api/admin/auth/login.ts เพราะเป็นด่านเดียวที่คนนอกเข้าถึงได้)
 */
import type { z } from 'zod';
import { getLimiter, getSecurityConfig, type SecurityConfig } from '../security/config.server';
import {
  formError,
  hashIp,
  LOCAL_HOSTNAMES,
  MESSAGES,
  parseBody,
  readBodyLimited,
} from '../security/guard';
import { LIMITS, type RateLimiter } from '../security/rate-limit';
import {
  TURNSTILE_RESPONSE_FIELD,
  TURNSTILE_TEST_HOSTNAME,
  TURNSTILE_TEST_SECRETS,
  verifyTurnstile,
} from '../security/turnstile';
import { fieldErrorsOf } from '../security/validate';

/** ฟอร์มหลังบ้านเป็นข้อความสั้นๆ (ฟอร์มที่แนบไฟล์ในงานถัดไปส่ง maxBodyBytes เอง) */
export const ADMIN_MAX_BODY_BYTES = 16 * 1024;

const READ_ONLY_METHODS = new Set(['GET', 'HEAD']);

/** หลังบ้านรับแค่ GET/HEAD (อ่าน) และ POST (เปลี่ยนข้อมูล) */
export function isAllowedAdminMethod(method: string): boolean {
  return READ_ONLY_METHODS.has(method) || method === 'POST';
}

export function isReadOnlyMethod(method: string): boolean {
  return READ_ONLY_METHODS.has(method);
}

function isLocalRequest(request: Request, config: SecurityConfig): boolean {
  return config.isDev || LOCAL_HOSTNAMES.has(new URL(request.url).hostname);
}

/** Origin ของคำขอเป็นเว็บเราไหม (ไม่มี Origin = ไม่ผ่าน) */
export function isSameOrigin(request: Request, config: SecurityConfig = getSecurityConfig()): boolean {
  const allowed = new Set<string>();
  if (config.siteOrigin) allowed.add(config.siteOrigin);
  if (isLocalRequest(request, config)) allowed.add(new URL(request.url).origin);
  const origin = request.headers.get('Origin');
  return Boolean(origin && allowed.has(origin));
}

export function clientIp(request: Request, config: SecurityConfig): string {
  return (
    request.headers.get('CF-Connecting-IP')?.trim() || (isLocalRequest(request, config) ? '127.0.0.1' : 'unknown')
  );
}

/** ตรวจโทเคน Turnstile ของฟอร์มล็อกอิน (เงื่อนไข hostname เหมือน guardForm) */
export async function checkAdminTurnstile(
  request: Request,
  fields: Record<string, unknown>,
  ip: string,
  config: SecurityConfig = getSecurityConfig(),
): Promise<Response | null> {
  if (!config.turnstileSecret) {
    console.error('[admin-guard] TURNSTILE_SECRET_KEY is not set');
    return formError(503, MESSAGES.unavailable);
  }
  const local = isLocalRequest(request, config);
  if (!local && TURNSTILE_TEST_SECRETS.has(config.turnstileSecret)) {
    console.error('[admin-guard] Turnstile TEST secret is used on the live site: rejecting');
    return formError(503, MESSAGES.unavailable);
  }
  const hostnames = new Set<string>();
  if (config.siteOrigin) hostnames.add(new URL(config.siteOrigin).hostname);
  if (local) {
    hostnames.add(new URL(request.url).hostname);
    for (const host of LOCAL_HOSTNAMES) hostnames.add(host);
    if (TURNSTILE_TEST_SECRETS.has(config.turnstileSecret)) hostnames.add(TURNSTILE_TEST_HOSTNAME);
  }
  const token = fields[TURNSTILE_RESPONSE_FIELD];
  const result = await verifyTurnstile({
    token: typeof token === 'string' ? token : null,
    secret: config.turnstileSecret,
    remoteIp: ip === 'unknown' ? null : ip,
    expectedHostnames: [...hostnames],
    expectedAction: 'admin-login',
  });
  if (result.ok) return null;
  console.warn(`[admin-guard] turnstile ${result.reason}`, result.detail);
  if (result.reason === 'missing') return formError(400, MESSAGES.noToken);
  if (result.reason === 'unavailable') return formError(503, MESSAGES.unavailable);
  return formError(403, MESSAGES.turnstileFailed);
}

export interface AdminGuardOptions {
  maxBodyBytes?: number;
  /** สำหรับเทสต์ */
  config?: SecurityConfig;
  limiter?: RateLimiter | null;
  /** แปลง error ของ zod เป็น error รายช่อง (ค่าเริ่มต้น: ใช้ชื่อช่องแรกของ path) */
  fieldErrors?: (error: z.ZodError) => Record<string, string>;
}

export type AdminGuardResult<T> =
  | { ok: true; data: T; fields: Record<string, unknown>; ip: string; ipHash: string }
  | { ok: false; response: Response };

export async function guardAdminForm<S extends z.ZodType>(
  request: Request,
  schema: S,
  options: AdminGuardOptions = {},
): Promise<AdminGuardResult<z.output<S>>> {
  const config = options.config ?? getSecurityConfig();
  const fail = (response: Response): AdminGuardResult<z.output<S>> => ({ ok: false, response });

  if (request.method !== 'POST') {
    return fail(formError(405, MESSAGES.method, undefined, { Allow: 'POST' }));
  }
  if (!config.siteOrigin && !isLocalRequest(request, config)) {
    console.error('[admin-guard] SITE_URL is not set: rejecting');
    return fail(formError(503, MESSAGES.unavailable));
  }
  if (!config.ipHashSalt) {
    console.error('[admin-guard] IP_HASH_SALT is not set');
    return fail(formError(503, MESSAGES.unavailable));
  }
  if (!isSameOrigin(request, config)) {
    console.warn('[admin-guard] blocked: origin');
    return fail(formError(403, MESSAGES.origin));
  }

  const ip = clientIp(request, config);
  const ipHash = await hashIp(ip, config.ipHashSalt);

  const limiter = options.limiter !== undefined ? options.limiter : getLimiter('ADMIN_LIMITER');
  if (!limiter) {
    console.error('[admin-guard] ADMIN_LIMITER is not configured');
    return fail(formError(503, MESSAGES.unavailable));
  }
  try {
    const { success } = await limiter.limit({ key: ipHash });
    if (!success) {
      console.warn('[admin-guard] blocked: rate limit');
      return fail(
        formError(429, MESSAGES.rateLimited, undefined, { 'Retry-After': String(LIMITS.ADMIN_LIMITER.period) }),
      );
    }
  } catch (error) {
    console.error('[admin-guard] rate limiter error:', error instanceof Error ? error.message : error);
    return fail(formError(503, MESSAGES.unavailable));
  }

  const maxBodyBytes = options.maxBodyBytes ?? ADMIN_MAX_BODY_BYTES;
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBodyBytes) return fail(formError(400, MESSAGES.tooLarge));
  const bytes = await readBodyLimited(request, maxBodyBytes);
  if (!bytes) return fail(formError(400, MESSAGES.tooLarge));
  const fields = await parseBody(bytes, request.headers.get('Content-Type') ?? '');
  if (!fields) return fail(formError(400, MESSAGES.badBody));

  const parsed = await schema.safeParseAsync(fields);
  if (!parsed.success) {
    return fail(formError(400, MESSAGES.invalid, (options.fieldErrors ?? fieldErrorsOf)(parsed.error)));
  }
  return { ok: true, data: parsed.data, fields, ip, ipHash };
}
