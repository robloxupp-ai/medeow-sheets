/**
 * Security headers ของทั้งเว็บ อยู่ที่เดียว ใช้ 2 ทาง:
 * 1. src/middleware.ts ใส่ให้หน้าที่ทำงานฝั่งเซิร์ฟเวอร์ (/api, /admin, checkout ฯลฯ)
 * 2. integrations/security-headers.ts เขียนไฟล์ _headers ตอน build ให้หน้าไฟล์นิ่ง
 *    (Cloudflare ส่งไฟล์นิ่งเองโดยไม่ผ่านโค้ด Worker จึงต้องใช้ _headers)
 *
 * ไฟล์นี้ใช้ได้ทั้งตอน build (Node) และใน Worker ห้าม import อะไรที่ผูกกับ runtime ใดอย่างหนึ่ง
 * และห้ามใส่ค่าลับ (header ทุกตัวคนทั่วไปเห็นได้)
 */

const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
const YOUTUBE_THUMBNAIL_ORIGIN = 'https://i.ytimg.com';

/** คืน origin ของ Supabase (เช่น https://xxxx.supabase.co) หรือ null ถ้ายังไม่ได้ตั้งค่า/ค่าผิดรูป */
export function getSupabaseOrigin(supabaseUrl: string | undefined): string | null {
  if (!supabaseUrl) return null;
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(supabaseUrl: string | undefined): string {
  const supabaseOrigin = getSupabaseOrigin(supabaseUrl);
  const supabaseImg = supabaseOrigin ? [supabaseOrigin] : [];
  // Supabase Realtime ใช้ websocket (wss://) บนโดเมนเดียวกัน
  const supabaseConnect = supabaseOrigin
    ? [supabaseOrigin, supabaseOrigin.replace(/^http/, 'ws')]
    : [];

  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", TURNSTILE_ORIGIN],
    'style-src': ["'self'"],
    'img-src': ["'self'", 'data:', YOUTUBE_THUMBNAIL_ORIGIN, ...supabaseImg],
    'font-src': ["'self'"],
    'connect-src': ["'self'", ...supabaseConnect],
    'frame-src': [TURNSTILE_ORIGIN, YOUTUBE_EMBED_ORIGIN],
    'frame-ancestors': ["'none'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
  };

  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}

/** header ที่ทุกหน้าต้องมี */
export function getBaseSecurityHeaders(supabaseUrl: string | undefined): Record<string, string> {
  return {
    'Content-Security-Policy': buildContentSecurityPolicy(supabaseUrl),
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    // สำรองให้เบราว์เซอร์เก่าที่ไม่รู้จัก frame-ancestors
    'X-Frame-Options': 'DENY',
  };
}

/** header เพิ่มเติมสำหรับ /admin และ /api: ห้ามเก็บแคช ห้ามขึ้น Google */
export const PRIVATE_ROUTE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
};

/**
 * หน้าที่ห้ามแคช/ห้ามขึ้น Google: หลังบ้าน, API, หน้าสั่งซื้อ/ชำระเงิน, หน้าขอบคุณ และหน้ายกเลิกรับข่าวสาร
 * (หน้าชำระเงิน หน้าขอบคุณ และหน้ายกเลิกรับข่าวสาร มีโทเคนลับใน URL)
 */
export const PRIVATE_ROUTE_PREFIXES = ['/admin', '/api', '/checkout', '/thank-you', '/unsubscribe'] as const;

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function isPrivateRoute(pathname: string): boolean {
  return matchesPrefix(pathname, PRIVATE_ROUTE_PREFIXES);
}

/** หน้าที่มีโทเคนลับใน URL (?t=...) ห้ามส่ง URL นี้ไปกับลิงก์หรือคำขอใดๆ ผ่าน Referer */
export const SECRET_URL_ROUTE_PREFIXES = ['/checkout/pay', '/thank-you', '/unsubscribe'] as const;

export const SECRET_URL_HEADERS: Readonly<Record<string, string>> = {
  'Referrer-Policy': 'no-referrer',
};

export function isSecretUrlRoute(pathname: string): boolean {
  return matchesPrefix(pathname, SECRET_URL_ROUTE_PREFIXES);
}

/** เนื้อหาไฟล์ _headers ของ Cloudflare (ใช้กับไฟล์นิ่งเท่านั้น) */
export function renderHeadersFile(supabaseUrl: string | undefined): string {
  const block = (pattern: string, headers: Record<string, string>) =>
    [pattern, ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`)].join('\n');

  const blocks = [block('/*', getBaseSecurityHeaders(supabaseUrl))];
  for (const prefix of PRIVATE_ROUTE_PREFIXES) {
    blocks.push(block(prefix, { ...PRIVATE_ROUTE_HEADERS }));
    blocks.push(block(`${prefix}/*`, { ...PRIVATE_ROUTE_HEADERS }));
  }

  return `# สร้างอัตโนมัติตอน build จาก src/lib/security-headers.ts ห้ามแก้ไฟล์นี้ตรงๆ\n${blocks.join('\n\n')}\n`;
}
