/**
 * Supabase client ที่ใช้ session ของแอดมินจาก cookie (ใช้ในหลังบ้าน)
 *
 * - ใช้ anon key + token ของแอดมินที่ล็อกอินแล้ว สิทธิ์จึงถูกคุมด้วย RLS (is_admin() = ต้องเป็น aal2)
 *   โค้ดหลังบ้านอ่าน/แก้ข้อมูลผ่าน client นี้ ไม่ใช้ service_role (กติกาข้อ 9: ป้องกัน 2 ชั้น)
 * - สร้างใหม่ทุก request ห้ามเก็บไว้ใช้ข้าม request (session เป็นของแต่ละคน)
 * - cookie ของ session: HttpOnly (JavaScript ในหน้าเว็บอ่านไม่ได้), Secure (ส่งผ่าน https เท่านั้น),
 *   SameSite=Lax (เว็บอื่นส่งฟอร์ม POST พร้อม cookie นี้ไม่ได้ แต่กดลิงก์เข้ามาจากอีเมล/หน้า Cloudflare Access
 *   แล้วยังล็อกอินอยู่) และหมดอายุในเบราว์เซอร์ภายใน 8 ชั่วโมง
 *   (localhost ถือเป็นที่ปลอดภัย เบราว์เซอร์จึงยอมเก็บ cookie Secure ตอนทดสอบในเครื่องด้วย)
 * - ตรวจว่าเป็นแอดมินจริงด้วย src/lib/admin/access.ts (ผ่าน src/middleware.ts) ไม่ใช่ที่ไฟล์นี้
 */
import type { AstroCookies } from 'astro';
import { createServerClient, parseCookieHeader } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMIN_SESSION_MAX_AGE_SECONDS } from '../admin/access';
import { getSupabasePublicConfig } from './config';

interface AdminSessionContext {
  request: Request;
  cookies: AstroCookies;
  /** Astro.response.headers หรือ context.response?.headers ใช้ใส่ header กันแคชเมื่อ cookie เปลี่ยน */
  responseHeaders?: Headers;
}

/** รอ Supabase ได้นานสุดเท่านี้ หลังบ้านจะได้ไม่ค้างถ้าฐานข้อมูลช้า */
const REQUEST_TIMEOUT_MS = 10_000;

const fetchWithTimeout: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

export const ADMIN_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
} as const;

export function createAdminSessionClient({
  request,
  cookies,
  responseHeaders,
}: AdminSessionContext): SupabaseClient {
  const { url, anonKey } = getSupabasePublicConfig();

  // cookie ที่ตั้ง/ลบไปแล้วใน request นี้ (ทับค่าจากเบราว์เซอร์)
  // ต้องมี: ถ้า signIn แล้ว signOut ใน request เดียวกัน (เช่น รหัสถูกแต่ไม่ใช่แอดมิน)
  // ไลบรารีจะลบเฉพาะ cookie ที่ getAll() เห็น ถ้าไม่รวมของที่เพิ่งตั้ง cookie session จะค้างอยู่
  const pending = new Map<string, string | null>();

  return createServerClient(url, anonKey, {
    global: { fetch: fetchWithTimeout },
    cookieOptions: { ...ADMIN_COOKIE_OPTIONS, maxAge: ADMIN_SESSION_MAX_AGE_SECONDS },
    cookies: {
      getAll() {
        const merged = new Map<string, string>();
        for (const { name, value } of parseCookieHeader(request.headers.get('Cookie') ?? '')) {
          merged.set(name, value ?? '');
        }
        for (const [name, value] of pending) {
          if (value === null) merged.delete(name);
          else merged.set(name, value);
        }
        return [...merged].map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value, options } of cookiesToSet) {
          pending.set(name, value && options?.maxAge !== 0 ? value : null);
          // ลบ cookie (ตอนออกจากระบบ) ไลบรารีส่ง maxAge 0 มา ต้องคงค่านั้นไว้
          const maxAge =
            typeof options?.maxAge === 'number'
              ? Math.min(options.maxAge, ADMIN_SESSION_MAX_AGE_SECONDS)
              : ADMIN_SESSION_MAX_AGE_SECONDS;
          cookies.set(name, value, { ...ADMIN_COOKIE_OPTIONS, maxAge });
        }
        // ไลบรารีส่ง Cache-Control: no-store มาให้เมื่อ cookie เปลี่ยน กันไม่ให้ session ไปค้างในแคช
        if (responseHeaders) {
          for (const [key, value] of Object.entries(headers ?? {})) responseHeaders.set(key, value);
        }
      },
    },
  });
}
