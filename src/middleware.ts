import { defineMiddleware } from 'astro:middleware';
import type { APIContext } from 'astro';
import {
  classifyAdminPath,
  decideAdminRoute,
  resolveAdminAccess,
  shouldDropSession,
  type AdminAccess,
} from './lib/admin/access';
import { createSupabaseAdminGateway } from './lib/admin/gateway.server';
import { isAllowedAdminMethod, isReadOnlyMethod, isSameOrigin } from './lib/admin/request-guard';
import { LOGIN_MESSAGES } from './lib/admin/login';
import { createAdminSessionClient } from './lib/supabase/admin-session';
import {
  getBaseSecurityHeaders,
  isPrivateRoute,
  isSecretUrlRoute,
  PRIVATE_ROUTE_HEADERS,
  SECRET_URL_HEADERS,
} from './lib/security-headers';

/**
 * 1) ด่านหลังบ้าน (ดูกติกาใน src/lib/admin/access.ts)
 *    - ทุก path ใต้ /admin (ยกเว้น /admin/login, /admin/mfa/*) และ /api/admin/* (ยกเว้น /api/admin/auth/*)
 *      ต้องมี session + ล็อกอินไม่เกิน 8 ชั่วโมง + aal2 + is_admin()
 *      ไม่ผ่าน: หน้าเว็บ → พาไปหน้าที่ถูกต้อง, API → 401
 *    - รับแค่ GET/HEAD/POST และ POST ต้องมี Origin เป็นเว็บเราเอง (กัน CSRF)
 * 2) ใส่ security headers ให้ทุกคำตอบที่สร้างฝั่งเซิร์ฟเวอร์
 *    (หน้าไฟล์นิ่งได้ header จากไฟล์ _headers แทน ดู integrations/security-headers.ts)
 *
 * PUBLIC_SUPABASE_URL เป็นค่าสาธารณะ ถูกฝังตอน build จึงตรงกับ _headers เสมอ
 */
const baseHeaders = getBaseSecurityHeaders(import.meta.env.PUBLIC_SUPABASE_URL);

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function jsonError(status: number, message: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ ok: false, message }), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function textError(status: number, message: string, extra: Record<string, string> = {}): Response {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

/** คืน Response ถ้าต้องหยุดคำขอไว้ตรงนี้ หรือ null ถ้าให้ไปต่อ */
async function adminGate(context: APIContext): Promise<Response | null> {
  const { request, url } = context;
  const kind = classifyAdminPath(url.pathname);
  if (kind === 'none') return null;

  // หน้าหลังบ้านต้องทำงานฝั่งเซิร์ฟเวอร์เสมอ ถ้าเผลอ prerender (ไฟล์นิ่งไม่ผ่านด่านนี้) ให้ build ล้มทันที
  if (context.isPrerendered) {
    throw new Error(`${url.pathname} must not be prerendered: add "export const prerender = false"`);
  }

  const isApi = kind === 'api' || kind === 'auth-api';
  const fail = isApi ? jsonError : textError;

  if (!isAllowedAdminMethod(request.method)) {
    return fail(405, 'ไม่รองรับคำขอนี้', { Allow: 'GET, HEAD, POST' });
  }
  if (!isReadOnlyMethod(request.method) && !isSameOrigin(request)) {
    console.warn(`[admin] blocked ${request.method} ${url.pathname}: origin`);
    return fail(403, 'ส่งคำขอไม่สำเร็จ กรุณารีเฟรชหน้าแล้วลองใหม่');
  }

  // หน้าล็อกอินและ API ล็อกอิน/ยืนยันรหัส/ออกจากระบบ ตรวจเองในไฟล์นั้น
  if (kind === 'login' || kind === 'auth-api') return null;

  let access: AdminAccess;
  let supabase: ReturnType<typeof createAdminSessionClient>;
  try {
    supabase = createAdminSessionClient({ request, cookies: context.cookies });
    access = await resolveAdminAccess(createSupabaseAdminGateway(supabase));
  } catch (error) {
    // ตรวจไม่ได้ = ไม่ให้เข้า (fail closed) ไม่บอกสาเหตุภายใน (กติกาข้อ 10)
    console.error('[admin] access check failed:', error instanceof Error ? error.message : error);
    return fail(503, LOGIN_MESSAGES.unavailable);
  }

  if (shouldDropSession(access)) {
    // ล็อกอินเกิน 8 ชั่วโมง หรือไม่ใช่แอดมิน: ลบ session ทั้งฝั่ง Supabase และ cookie
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  }

  const decision = decideAdminRoute(kind, access, url.pathname);
  if (decision.action === 'unauthorized') return jsonError(401, LOGIN_MESSAGES.sessionGone);
  if (decision.action === 'redirect') return context.redirect(decision.location, 303);

  if (access.status === 'ok' || access.status === 'mfa-setup' || access.status === 'mfa-verify') {
    context.locals.admin = {
      user: access.user,
      loginAt: access.loginAt,
      stage: access.status === 'ok' ? 'full' : 'mfa',
      supabase,
    };
  }
  return null;
}

export const onRequest = defineMiddleware(async (context, next) => {
  const response = (await adminGate(context)) ?? (await next());

  // หน้า prerender ถูกเขียนเป็นไฟล์ตอน build header ตรงนี้ไม่ถูกส่งไปไหน
  if (context.isPrerendered) return response;

  const headers: Record<string, string> = { ...baseHeaders };
  // ตอน npm run dev, Vite ใช้สคริปต์และสไตล์แบบ inline จึงไม่ใส่ CSP (ของจริงตอน build มีครบ)
  if (import.meta.env.DEV) delete headers['Content-Security-Policy'];
  if (isPrivateRoute(context.url.pathname)) Object.assign(headers, PRIVATE_ROUTE_HEADERS);
  if (isSecretUrlRoute(context.url.pathname)) Object.assign(headers, SECRET_URL_HEADERS);

  return withHeaders(response, headers);
});

function withHeaders(response: Response, headers: Record<string, string>): Response {
  try {
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  } catch {
    // บางคำตอบ (เช่น Response.redirect) แก้ header ไม่ได้ ให้สร้างใหม่
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
    return copy;
  }
}
