import { describe, expect, it } from 'vitest';
import {
  adminLoginSchema,
  attemptPasswordLogin,
  attemptTotp,
  failureDelayMs,
  LOCK_AFTER_FAILURES,
  maskEmail,
  totpCodeSchema,
  type PasswordLoginDeps,
  type TotpDeps,
} from '../../src/lib/admin/login';
import { guardAdminForm, isSameOrigin } from '../../src/lib/admin/request-guard';
import { createMemoryLimiter } from '../../src/lib/security/rate-limit';
import type { SecurityConfig } from '../../src/lib/security/config.server';

const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

/** ระบบล็อกอินปลอม: รหัสที่ถูกคือ correct-horse สำหรับ owner@example.com (แอดมิน) และ staff@example.com (ไม่ใช่) */
function fakeLogin(initialFailures = 0) {
  const failures: Array<{ reason: string; userId: string | null; email?: string }> = [];
  const sleeps: number[] = [];
  let signedOut = 0;
  const deps: PasswordLoginDeps = {
    async countRecentFailures() {
      return initialFailures + failures.length;
    },
    async recordFailure(attempt) {
      failures.push(attempt);
    },
    async sleep(ms) {
      sleeps.push(ms);
    },
    async signIn(email, password) {
      if (password !== 'correct-horse') return null;
      if (email === 'owner@example.com') return ADMIN_ID;
      if (email === 'staff@example.com') return OTHER_ID;
      return null;
    },
    async isAdminAccount(userId) {
      return userId === ADMIN_ID;
    },
    async hasVerifiedTotp() {
      return true;
    },
    async signOut() {
      signedOut += 1;
    },
  };
  return { deps, failures, sleeps, signedOut: () => signedOut };
}

const login = (email: string, password: string, deps: PasswordLoginDeps) =>
  attemptPasswordLogin({ email, password, ipHash: 'hash-a' }, deps);

describe('ล็อกอินด้วยรหัสผ่าน', () => {
  it('รหัสถูก + เป็นแอดมิน → ไปหน้าใส่รหัส 6 หลัก (ยังไม่ได้เข้าหลังบ้าน)', async () => {
    const { deps, failures } = fakeLogin();
    expect(await login('owner@example.com', 'correct-horse', deps)).toEqual({
      ok: true,
      redirect: '/admin/mfa/verify',
    });
    expect(failures).toHaveLength(0);
  });

  it('รหัสผิด / ไม่มีอีเมลนี้ / ไม่ใช่แอดมิน → ผลเหมือนกันทุกกรณี และบันทึกความล้มเหลว', async () => {
    const { deps, failures, signedOut } = fakeLogin();
    const wrong = await login('owner@example.com', 'nope', deps);
    const unknown = await login('nobody@example.com', 'correct-horse', deps);
    const notAdmin = await login('staff@example.com', 'correct-horse', deps);
    expect(wrong).toEqual({ ok: false, kind: 'invalid' });
    expect(unknown).toEqual(wrong);
    expect(notAdmin).toEqual(wrong);
    // บัญชีที่ไม่ใช่แอดมิน: session ที่เพิ่งได้ต้องถูกลบ
    expect(signedOut()).toBe(1);
    expect(failures.map((f) => f.reason)).toEqual(['bad_credentials', 'bad_credentials', 'not_admin']);
    expect(failures[2].userId).toBe(OTHER_ID);
  });

  it('ผิดซ้ำจาก IP เดิม → หน่วงเวลาเพิ่มขึ้นเรื่อยๆ แล้วถูกล็อก (ไม่ตรวจรหัสเลยแม้รหัสถูก)', async () => {
    const { deps, sleeps } = fakeLogin();
    for (let i = 0; i < LOCK_AFTER_FAILURES; i++) {
      expect(await login('owner@example.com', `guess-${i}`, deps)).toEqual({ ok: false, kind: 'invalid' });
    }
    expect(sleeps.slice(0, 5)).toEqual([0, 1000, 2000, 4000, 8000]);
    expect(sleeps.every((ms, i) => i === 0 || ms >= sleeps[i - 1])).toBe(true);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(10_000);

    expect(await login('owner@example.com', 'correct-horse', deps)).toEqual({ ok: false, kind: 'locked' });
  });

  it('failureDelayMs และ maskEmail', () => {
    expect(failureDelayMs(0)).toBe(0);
    expect(failureDelayMs(1)).toBe(1000);
    expect(failureDelayMs(20)).toBe(10_000);
    expect(maskEmail('Owner@Gmail.com')).toBe('ow***@gmail.com');
    expect(maskEmail('a@b.co')).toBe('a***@b.co');
    expect(maskEmail('not-an-email')).toBe('***');
  });

  it('zod: รหัสผ่านไม่ถูกตัดช่องว่าง, อีเมลแปลงเป็นตัวพิมพ์เล็ก, ชนิดผิดถูกปฏิเสธ', () => {
    const ok = adminLoginSchema.safeParse({ email: ' Owner@Example.com ', password: ' pass ' });
    expect(ok.success && ok.data).toEqual({ email: 'owner@example.com', password: ' pass ' });
    expect(adminLoginSchema.safeParse({ email: 'owner@example.com', password: ['x'] }).success).toBe(false);
    expect(adminLoginSchema.safeParse({ email: 'owner@example.com', password: 'x'.repeat(201) }).success).toBe(false);
    expect(totpCodeSchema.safeParse({ code: '123 456' }).success).toBe(true);
    expect(totpCodeSchema.safeParse({ code: '12345' }).success).toBe(false);
    expect(totpCodeSchema.safeParse({ code: 123456 }).success).toBe(false);
  });
});

describe('รหัส 6 หลัก', () => {
  function fakeTotp(initialFailures = 0, factorId: string | null = 'factor-1') {
    const failures: string[] = [];
    const deps: TotpDeps = {
      async countRecentFailures() {
        return initialFailures + failures.length;
      },
      async recordFailure(attempt) {
        failures.push(attempt.reason);
      },
      async sleep() {},
      async findFactorId() {
        return factorId;
      },
      async verify(_factorId, code) {
        return code === '654321';
      },
    };
    return { deps, failures };
  }
  const input = (code: string) => ({ code, userId: ADMIN_ID, ipHash: 'hash-a' });

  it('รหัสถูก → เข้า /admin, รหัสผิด → บันทึกความล้มเหลว', async () => {
    const { deps, failures } = fakeTotp();
    expect(await attemptTotp(input('000000'), deps)).toEqual({ ok: false, kind: 'invalid' });
    expect(failures).toEqual(['bad_code']);
    expect(await attemptTotp(input('654321'), deps)).toEqual({ ok: true, redirect: '/admin' });
  });

  it('ผิดครบจำนวน → ถูกล็อก แม้ใส่รหัสถูก', async () => {
    const { deps } = fakeTotp(LOCK_AFTER_FAILURES);
    expect(await attemptTotp(input('654321'), deps)).toEqual({ ok: false, kind: 'locked' });
  });

  it('ไม่มี factor → แจ้งให้สแกน QR ใหม่', async () => {
    const { deps } = fakeTotp(0, null);
    expect(await attemptTotp(input('654321'), deps)).toEqual({ ok: false, kind: 'no-factor' });
  });
});

describe('ด่านคำขอหลังบ้าน (POST + Origin + ADMIN_LIMITER)', () => {
  const config: SecurityConfig = {
    siteOrigin: 'https://shop.example.com',
    turnstileSecret: 'secret',
    ipHashSalt: 'salt',
    isDev: false,
  };
  const post = (origin: string | null, body = 'code=123456') =>
    new Request('https://shop.example.com/api/admin/auth/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'CF-Connecting-IP': '203.0.113.9',
        ...(origin ? { Origin: origin } : {}),
      },
      body,
    });

  it('Origin ต้องเป็นเว็บเราเอง (กัน CSRF)', () => {
    expect(isSameOrigin(post('https://shop.example.com'), config)).toBe(true);
    expect(isSameOrigin(post('https://evil.example'), config)).toBe(false);
    expect(isSameOrigin(post(null), config)).toBe(false);
  });

  it('เว็บอื่นส่งมา → 403, GET → 405, ผ่านครบ → ได้ข้อมูลที่ตรวจแล้ว', async () => {
    const limiter = createMemoryLimiter({ limit: 30, period: 60 });
    const evil = await guardAdminForm(post('https://evil.example'), totpCodeSchema, { config, limiter });
    expect(!evil.ok && evil.response.status).toBe(403);

    const get = await guardAdminForm(
      new Request('https://shop.example.com/api/admin/auth/mfa'),
      totpCodeSchema,
      { config, limiter },
    );
    expect(!get.ok && get.response.status).toBe(405);

    const ok = await guardAdminForm(post('https://shop.example.com'), totpCodeSchema, { config, limiter });
    expect(ok.ok && ok.data).toEqual({ code: '123456' });
  });

  it('ส่งถี่เกิน ADMIN_LIMITER → 429', async () => {
    const limiter = createMemoryLimiter({ limit: 2, period: 60 });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const result = await guardAdminForm(post('https://shop.example.com'), totpCodeSchema, { config, limiter });
      statuses.push(result.ok ? 200 : result.response.status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });
});
