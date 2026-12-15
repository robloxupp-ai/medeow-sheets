/**
 * กติกาว่าใครเข้าหลังบ้านได้ (โค้ดล้วน ไม่เรียกเน็ต ทดสอบได้ใน tests/admin/)
 *
 * เข้าหน้า/API หลังบ้านได้เมื่อครบทุกข้อ:
 *   1. มี session ที่ Supabase Auth ยืนยันแล้ว (getUser เรียกเซิร์ฟเวอร์ ไม่เชื่อ cookie อย่างเดียว)
 *   2. ล็อกอินมาไม่เกิน 8 ชั่วโมง (นับจากตอนใส่รหัสผ่าน ไม่ใช่ตอนต่ออายุ token)
 *   3. ผ่านรหัส 6 หลัก (TOTP) แล้ว = session เป็น aal2
 *   4. is_admin() ในฐานข้อมูลตอบ true (อยู่ในตาราง admins + aal2)
 *
 * ทางเข้าที่ไม่ต้องผ่านด่านนี้ (แต่มีด่านของตัวเอง):
 *   /admin/login, /admin/mfa/*, /api/admin/auth/*
 */

/** อายุ session สูงสุดนับจากล็อกอินด้วยรหัสผ่าน */
export const ADMIN_SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

export const ADMIN_PATHS = {
  home: '/admin',
  login: '/admin/login',
  mfaSetup: '/admin/mfa/setup',
  mfaVerify: '/admin/mfa/verify',
} as const;

export type AdminRouteKind =
  /** หน้าหลังบ้านที่ต้องเป็นแอดมินเต็มขั้น */
  | 'page'
  /** API หลังบ้านที่ต้องเป็นแอดมินเต็มขั้น */
  | 'api'
  /** หน้าล็อกอิน (ใครก็เปิดได้) */
  | 'login'
  /** หน้าตั้ง/ใส่รหัส 6 หลัก (ต้องผ่านรหัสผ่านแล้ว และอยู่ในตาราง admins) */
  | 'mfa'
  /** API ล็อกอิน/ยืนยันรหัส/ออกจากระบบ (แต่ละตัวตรวจเอง) */
  | 'auth-api'
  /** ไม่ใช่หลังบ้าน */
  | 'none';

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** ตัด / ท้าย และ // ซ้อน ให้ /admin/ กับ /admin//x ถูกนับเป็นหลังบ้านด้วย */
function normalize(pathname: string): string {
  const collapsed = pathname.replace(/\/{2,}/g, '/');
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
}

export function classifyAdminPath(rawPathname: string): AdminRouteKind {
  let pathname: string;
  try {
    // %2F, %61dmin ฯลฯ ถอดก่อน กันการหลบด่านด้วยการเข้ารหัส URL
    pathname = normalize(decodeURIComponent(rawPathname)).toLowerCase();
  } catch {
    pathname = normalize(rawPathname).toLowerCase();
  }

  if (under(pathname, '/api/admin/auth')) return 'auth-api';
  if (under(pathname, '/api/admin')) return 'api';
  if (pathname === ADMIN_PATHS.login) return 'login';
  if (under(pathname, '/admin/mfa')) return 'mfa';
  if (under(pathname, '/admin')) return 'page';
  return 'none';
}

/* ---------------------------------------------------------------------------
 * เวลาล็อกอิน: อ่านจาก amr ใน JWT ของ Supabase
 * amr = [{ method: 'password', timestamp: 1700000000 }, { method: 'totp', timestamp: ... }]
 * timestamp ของ password ไม่เปลี่ยนตอนต่ออายุ token จึงใช้นับ 8 ชั่วโมงได้
 * ------------------------------------------------------------------------- */

export type AmrList = ReadonlyArray<{ method: string; timestamp: number } | string>;

/** วินาที (Unix) ที่ล็อกอินด้วยรหัสผ่าน หรือ null ถ้าไม่รู้ (= ถือว่าหมดอายุ) */
export function loginTimeFromAmr(amr: AmrList | null | undefined): number | null {
  if (!Array.isArray(amr)) return null;
  const times = amr
    .filter(
      (entry): entry is { method: string; timestamp: number } =>
        typeof entry === 'object' &&
        entry !== null &&
        entry.method === 'password' &&
        typeof entry.timestamp === 'number' &&
        Number.isFinite(entry.timestamp),
    )
    .map((entry) => entry.timestamp);
  return times.length ? Math.min(...times) : null;
}

export function isSessionExpired(loginAt: number | null, nowSeconds: number): boolean {
  if (loginAt === null) return true;
  // เวลาในอนาคตเกิน 5 นาที = แปลก ถือว่าหมดอายุ
  if (loginAt > nowSeconds + 300) return true;
  return nowSeconds - loginAt >= ADMIN_SESSION_MAX_AGE_SECONDS;
}

/* ---------------------------------------------------------------------------
 * ตัวตัดสินใจ
 * ------------------------------------------------------------------------- */

export interface AdminUser {
  id: string;
  email: string;
}

/**
 * สิ่งที่ต้องถาม Supabase (ของจริงอยู่ใน gateway.server.ts ของปลอมอยู่ในเทสต์)
 * ทุกฟังก์ชันโยน error ได้ ผู้เรียกต้องถือว่า "เข้าไม่ได้" (fail closed)
 */
export interface AdminAuthGateway {
  /** ผู้ใช้จาก session ที่ Supabase Auth ยืนยันแล้ว (null = ไม่มี session หรือ session ใช้ไม่ได้) */
  getUser(): Promise<AdminUser | null>;
  /** aal ปัจจุบันของ session และรายการวิธีที่ใช้ล็อกอิน (amr) */
  getAssurance(): Promise<{ level: 'aal1' | 'aal2' | null; amr: AmrList | null }>;
  /** ผู้ใช้คนนี้มี factor TOTP ที่ยืนยันแล้วหรือยัง */
  hasVerifiedTotp(): Promise<boolean>;
  /** public.is_admin() (ต้อง aal2 + อยู่ในตาราง admins) */
  isAdmin(): Promise<boolean>;
  /** อยู่ในตาราง admins ไหม (ใช้ตอนยังเป็น aal1 ซึ่ง is_admin() ยังตอบ false เสมอ) */
  isAdminAccount(userId: string): Promise<boolean>;
}

export type AdminAccess =
  | { status: 'ok'; user: AdminUser; loginAt: number }
  /** ไม่มี session */
  | { status: 'anonymous' }
  /** มี session แต่ไม่ใช่แอดมิน (ต้องลบ session แล้วไปหน้าล็อกอิน) */
  | { status: 'not-admin'; user: AdminUser }
  /** ล็อกอินเกิน 8 ชั่วโมง (ต้องลบ session แล้วไปหน้าล็อกอิน) */
  | { status: 'expired'; user: AdminUser }
  /** ผ่านรหัสผ่านแล้ว แต่ยังไม่เคยตั้งแอปรหัส 6 หลัก */
  | { status: 'mfa-setup'; user: AdminUser; loginAt: number }
  /** ผ่านรหัสผ่านแล้ว ต้องใส่รหัส 6 หลัก */
  | { status: 'mfa-verify'; user: AdminUser; loginAt: number };

/**
 * ตรวจ session ตามลำดับ: มี session → ไม่หมดอายุ → aal2 → is_admin()
 * ตอน aal1 ตรวจว่าอยู่ในตาราง admins ก่อนพาไปหน้ารหัส 6 หลัก (คนนอกไม่ควรได้ตั้ง MFA)
 */
export async function resolveAdminAccess(
  gateway: AdminAuthGateway,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<AdminAccess> {
  const user = await gateway.getUser();
  if (!user) return { status: 'anonymous' };

  const { level, amr } = await gateway.getAssurance();
  const loginAt = loginTimeFromAmr(amr);
  if (isSessionExpired(loginAt, nowSeconds) || loginAt === null) return { status: 'expired', user };

  if (level === 'aal2') {
    return (await gateway.isAdmin()) ? { status: 'ok', user, loginAt } : { status: 'not-admin', user };
  }

  if (!(await gateway.isAdminAccount(user.id))) return { status: 'not-admin', user };
  return (await gateway.hasVerifiedTotp())
    ? { status: 'mfa-verify', user, loginAt }
    : { status: 'mfa-setup', user, loginAt };
}

/** หน้าที่ควรพาไปสำหรับแต่ละสถานะ (null = เข้าได้) */
export function redirectFor(access: AdminAccess): string | null {
  switch (access.status) {
    case 'ok':
      return null;
    case 'mfa-setup':
      return ADMIN_PATHS.mfaSetup;
    case 'mfa-verify':
      return ADMIN_PATHS.mfaVerify;
    case 'expired':
      return `${ADMIN_PATHS.login}?expired=1`;
    default:
      return ADMIN_PATHS.login;
  }
}

export type AdminRouteDecision =
  | { action: 'next' }
  | { action: 'redirect'; location: string }
  /** API: ตอบ 401 */
  | { action: 'unauthorized' };

/**
 * ตัดสินว่าคำขอไป path ประเภท kind ด้วยสถานะ access จะได้อะไร
 * - page/api: ต้อง ok เท่านั้น (API ไม่พาไปไหน ตอบ 401)
 * - mfa: ต้องผ่านรหัสผ่านแล้วและอยู่ในตาราง admins ไปหน้า setup/verify ให้ตรงกับสถานะ
 */
export function decideAdminRoute(kind: AdminRouteKind, access: AdminAccess, pathname: string): AdminRouteDecision {
  const target = redirectFor(access);

  if (kind === 'api') return access.status === 'ok' ? { action: 'next' } : { action: 'unauthorized' };

  if (kind === 'mfa') {
    if (access.status === 'ok') return { action: 'redirect', location: ADMIN_PATHS.home };
    if (access.status === 'mfa-setup' || access.status === 'mfa-verify') {
      const here = pathname.replace(/\/+$/, '').toLowerCase();
      return here === target ? { action: 'next' } : { action: 'redirect', location: target! };
    }
    return { action: 'redirect', location: target ?? ADMIN_PATHS.login };
  }

  if (kind === 'page') return target === null ? { action: 'next' } : { action: 'redirect', location: target };
  return { action: 'next' };
}

/** สถานะที่ต้องลบ session ทิ้งก่อนพาไปหน้าล็อกอิน */
export function shouldDropSession(access: AdminAccess): boolean {
  return access.status === 'not-admin' || access.status === 'expired';
}
