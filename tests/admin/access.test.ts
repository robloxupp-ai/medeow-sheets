import { describe, expect, it } from 'vitest';
import {
  ADMIN_SESSION_MAX_AGE_SECONDS,
  classifyAdminPath,
  decideAdminRoute,
  loginTimeFromAmr,
  resolveAdminAccess,
  shouldDropSession,
  type AdminAuthGateway,
} from '../../src/lib/admin/access';

const NOW = 1_800_000_000;
const USER = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com' };

interface FakeState {
  user?: typeof USER | null;
  level?: 'aal1' | 'aal2' | null;
  loginAt?: number;
  inAdminsTable?: boolean;
  hasTotp?: boolean;
}

/** จำลอง Supabase: is_admin() = aal2 + อยู่ในตาราง admins (เหมือนฟังก์ชันจริงในฐานข้อมูล) */
function fakeGateway(state: FakeState): AdminAuthGateway & { calls: string[] } {
  const calls: string[] = [];
  const {
    user = USER,
    level = 'aal2',
    loginAt = NOW - 60,
    inAdminsTable = true,
    hasTotp = true,
  } = state;
  return {
    calls,
    async getUser() {
      calls.push('getUser');
      return user;
    },
    async getAssurance() {
      calls.push('getAssurance');
      const amr = [{ method: 'password', timestamp: loginAt }];
      if (level === 'aal2') amr.push({ method: 'totp', timestamp: loginAt + 30 });
      return { level, amr };
    },
    async hasVerifiedTotp() {
      calls.push('hasVerifiedTotp');
      return hasTotp;
    },
    async isAdmin() {
      calls.push('isAdmin');
      return level === 'aal2' && inAdminsTable;
    },
    async isAdminAccount() {
      calls.push('isAdminAccount');
      return inAdminsTable;
    },
  };
}

async function check(state: FakeState, pathname = '/admin') {
  const access = await resolveAdminAccess(fakeGateway(state), NOW);
  const kind = classifyAdminPath(pathname);
  return { access, decision: decideAdminRoute(kind, access, pathname) };
}

describe('ด่านหลังบ้าน: 4 กรณีหลัก', () => {
  it('ไม่มี session → หน้าเว็บไปหน้าล็อกอิน / API ได้ 401', async () => {
    const page = await check({ user: null }, '/admin/orders');
    expect(page.access.status).toBe('anonymous');
    expect(page.decision).toEqual({ action: 'redirect', location: '/admin/login' });

    const api = await check({ user: null }, '/api/admin/orders');
    expect(api.decision).toEqual({ action: 'unauthorized' });
  });

  it('มี session แต่ยัง aal1 (ยังไม่ใส่รหัส 6 หลัก) → เข้าหลังบ้านไม่ได้ ไปหน้ารหัส 6 หลัก / API 401', async () => {
    const page = await check({ level: 'aal1' }, '/admin');
    expect(page.access.status).toBe('mfa-verify');
    expect(page.decision).toEqual({ action: 'redirect', location: '/admin/mfa/verify' });

    const api = await check({ level: 'aal1' }, '/api/admin/orders');
    expect(api.decision).toEqual({ action: 'unauthorized' });

    // ยังไม่เคยตั้งแอป → ไปหน้าตั้งค่า
    const setup = await check({ level: 'aal1', hasTotp: false }, '/admin/products');
    expect(setup.decision).toEqual({ action: 'redirect', location: '/admin/mfa/setup' });
  });

  it('aal2 แต่ไม่อยู่ในตาราง admins → เข้าไม่ได้ และต้องลบ session ทิ้ง', async () => {
    const page = await check({ level: 'aal2', inAdminsTable: false }, '/admin');
    expect(page.access.status).toBe('not-admin');
    expect(shouldDropSession(page.access)).toBe(true);
    expect(page.decision).toEqual({ action: 'redirect', location: '/admin/login' });

    const api = await check({ level: 'aal2', inAdminsTable: false }, '/api/admin/orders');
    expect(api.decision).toEqual({ action: 'unauthorized' });
  });

  it('แอดมินจริง (aal2 + อยู่ในตาราง admins) → เข้าได้ทั้งหน้าเว็บและ API', async () => {
    const page = await check({}, '/admin/orders');
    expect(page.access).toMatchObject({ status: 'ok', user: USER, loginAt: NOW - 60 });
    expect(page.decision).toEqual({ action: 'next' });

    const api = await check({}, '/api/admin/orders');
    expect(api.decision).toEqual({ action: 'next' });
  });
});

describe('ด่านหลังบ้าน: กรณีอื่น', () => {
  it('บัญชีที่ผ่านรหัสผ่าน (aal1) แต่ไม่อยู่ในตาราง admins → ไม่ได้ไปหน้าตั้งรหัส 6 หลัก', async () => {
    const result = await check({ level: 'aal1', inAdminsTable: false, hasTotp: false }, '/admin/mfa/setup');
    expect(result.access.status).toBe('not-admin');
    expect(result.decision).toEqual({ action: 'redirect', location: '/admin/login' });
  });

  it('ล็อกอินครบ 8 ชั่วโมง → หมดอายุ ต้องล็อกอินใหม่ (แม้เป็น aal2)', async () => {
    const justBefore = await check({ loginAt: NOW - ADMIN_SESSION_MAX_AGE_SECONDS + 1 });
    expect(justBefore.access.status).toBe('ok');

    const expired = await check({ loginAt: NOW - ADMIN_SESSION_MAX_AGE_SECONDS });
    expect(expired.access.status).toBe('expired');
    expect(shouldDropSession(expired.access)).toBe(true);
    expect(expired.decision).toEqual({ action: 'redirect', location: '/admin/login?expired=1' });

    const api = await check({ loginAt: NOW - 9 * 3600 }, '/api/admin/x');
    expect(api.decision).toEqual({ action: 'unauthorized' });
  });

  it('ไม่รู้เวลาล็อกอิน (amr ไม่มีเวลา) → ถือว่าหมดอายุ', () => {
    expect(loginTimeFromAmr(null)).toBeNull();
    expect(loginTimeFromAmr(['password', 'totp'])).toBeNull();
    expect(loginTimeFromAmr([{ method: 'totp', timestamp: 5 }])).toBeNull();
    expect(loginTimeFromAmr([{ method: 'password', timestamp: 9 }, { method: 'password', timestamp: 7 }])).toBe(7);
  });

  it('หน้า mfa: แอดมินที่ผ่านแล้วถูกพากลับ /admin และ setup/verify พาไปหน้าที่ตรงกับสถานะ', async () => {
    expect((await check({}, '/admin/mfa/verify')).decision).toEqual({ action: 'redirect', location: '/admin' });
    expect((await check({ level: 'aal1' }, '/admin/mfa/verify')).decision).toEqual({ action: 'next' });
    expect((await check({ level: 'aal1' }, '/admin/mfa/setup')).decision).toEqual({
      action: 'redirect',
      location: '/admin/mfa/verify',
    });
    expect((await check({ level: 'aal1', hasTotp: false }, '/admin/mfa/setup')).decision).toEqual({ action: 'next' });
    expect((await check({ user: null }, '/admin/mfa/setup')).decision).toEqual({
      action: 'redirect',
      location: '/admin/login',
    });
  });

  it('จำแนก path หลังบ้าน รวมถึงการหลบด่านด้วยตัวพิมพ์ใหญ่/เข้ารหัส/เครื่องหมาย / ซ้อน', () => {
    expect(classifyAdminPath('/admin')).toBe('page');
    expect(classifyAdminPath('/admin/')).toBe('page');
    expect(classifyAdminPath('/ADMIN/orders')).toBe('page');
    expect(classifyAdminPath('/%61dmin/orders')).toBe('page');
    expect(classifyAdminPath('//admin//orders')).toBe('page');
    expect(classifyAdminPath('/admin/login')).toBe('login');
    expect(classifyAdminPath('/admin/login/x')).toBe('page');
    expect(classifyAdminPath('/admin/mfa/setup')).toBe('mfa');
    expect(classifyAdminPath('/api/admin/orders')).toBe('api');
    expect(classifyAdminPath('/api/admin')).toBe('api');
    expect(classifyAdminPath('/api/admin/auth/login')).toBe('auth-api');
    expect(classifyAdminPath('/administrator')).toBe('none');
    expect(classifyAdminPath('/api/orders')).toBe('none');
    expect(classifyAdminPath('/')).toBe('none');
  });
});
