import { defineMiddleware } from 'astro:middleware';
import {
  getBaseSecurityHeaders,
  isPrivateRoute,
  isSecretUrlRoute,
  PRIVATE_ROUTE_HEADERS,
  SECRET_URL_HEADERS,
} from './lib/security-headers';

/**
 * ใส่ security headers ให้ทุกคำตอบที่สร้างฝั่งเซิร์ฟเวอร์
 * (หน้าไฟล์นิ่งได้ header จากไฟล์ _headers แทน ดู integrations/security-headers.ts)
 *
 * PUBLIC_SUPABASE_URL เป็นค่าสาธารณะ ถูกฝังตอน build จึงตรงกับ _headers เสมอ
 */
const baseHeaders = getBaseSecurityHeaders(import.meta.env.PUBLIC_SUPABASE_URL);

export const onRequest = defineMiddleware(async (context, next) => {
  const response = await next();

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
