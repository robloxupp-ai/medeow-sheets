/**
 * Supabase client ที่ใช้ session ของแอดมินจาก cookie (ใช้ในหลังบ้าน งานที่ 12)
 *
 * - ใช้ anon key + token ของแอดมินที่ล็อกอินแล้ว สิทธิ์จึงถูกคุมด้วย RLS (is_admin() = ต้องเป็น aal2)
 * - สร้างใหม่ทุก request ห้ามเก็บไว้ใช้ข้าม request (session เป็นของแต่ละคน)
 * - cookie ของ session ตั้งเป็น httpOnly + secure + sameSite=strict
 *   เพราะหลังบ้านคุยกับ Supabase ผ่านเซิร์ฟเวอร์เท่านั้น เบราว์เซอร์ไม่ต้องอ่าน cookie นี้
 *
 * TODO (งานที่ 12): middleware ของ /admin ต้องเรียก supabase.auth.getUser() (ไม่ใช่ getSession())
 *   และตรวจ aal2 ก่อนทุกหน้าและทุก API ใต้ /admin
 */
import type { AstroCookies } from 'astro';
import { createServerClient, parseCookieHeader } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabasePublicConfig } from './config';

interface AdminSessionContext {
  request: Request;
  cookies: AstroCookies;
  /** Astro.response.headers หรือ context.response?.headers ใช้ใส่ header กันแคชเมื่อ cookie เปลี่ยน */
  responseHeaders?: Headers;
}

export function createAdminSessionClient({
  request,
  cookies,
  responseHeaders,
}: AdminSessionContext): SupabaseClient {
  const { url, anonKey } = getSupabasePublicConfig();
  const secure = new URL(request.url).protocol === 'https:';

  return createServerClient(url, anonKey, {
    cookieOptions: {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: '/',
    },
    cookies: {
      getAll() {
        return parseCookieHeader(request.headers.get('Cookie') ?? '').map(({ name, value }) => ({
          name,
          value: value ?? '',
        }));
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value, options } of cookiesToSet) {
          cookies.set(name, value, {
            ...options,
            httpOnly: true,
            secure,
            sameSite: 'strict',
            path: '/',
          });
        }
        // ไลบรารีส่ง Cache-Control: no-store มาให้เมื่อ cookie เปลี่ยน กันไม่ให้ session ไปค้างในแคช
        if (responseHeaders) {
          for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, value);
        }
      },
    },
  });
}
