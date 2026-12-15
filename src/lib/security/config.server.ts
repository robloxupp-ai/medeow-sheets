/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (อ่านค่าลับจาก cloudflare:workers)
 * ============================================================================
 *
 * ค่าตั้งค่าของชุดป้องกันฟอร์ม อ่านตอน Worker ทำงาน
 * - TURNSTILE_SECRET_KEY, IP_HASH_SALT: Secret ของ Worker (ในเครื่องอ่านจาก .env)
 * - FORM_LIMITER / LOOKUP_LIMITER / ADMIN_LIMITER: Rate Limiting binding (ประกาศใน cloudflare.config.ts)
 * - SITE_URL: ที่อยู่เว็บจริง ฝังตอน build ผ่าน `site` ใน astro.config.mjs (import.meta.env.SITE)
 */
import { env } from 'cloudflare:workers';
import { resolveLimiter, type LimiterName, type RateLimiter } from './rate-limit';

export interface SecurityConfig {
  /** origin ของเว็บจริง เช่น https://example.com หรือ null ถ้ายังไม่ได้ตั้ง SITE_URL */
  siteOrigin: string | null;
  turnstileSecret: string;
  ipHashSalt: string;
  /** true = npm run dev (ผ่อนบางข้อให้ทดสอบในเครื่องได้) */
  isDev: boolean;
}

function toOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

export function getSecurityConfig(): SecurityConfig {
  const values = env as unknown as Record<string, unknown>;
  const read = (name: string) => (typeof values[name] === 'string' ? (values[name] as string).trim() : '');
  return {
    siteOrigin: toOrigin(import.meta.env.SITE),
    turnstileSecret: read('TURNSTILE_SECRET_KEY'),
    ipHashSalt: read('IP_HASH_SALT'),
    isDev: Boolean(import.meta.env.DEV),
  };
}

/** คืนตัวจำกัดจำนวนครั้งตามชื่อ (ไม่มี binding บนเว็บจริง = null แล้ว guard จะปฏิเสธคำขอ) */
export function getLimiter(name: LimiterName): RateLimiter | null {
  const values = env as unknown as Record<string, unknown>;
  return resolveLimiter(name, values[name], Boolean(import.meta.env.DEV));
}
