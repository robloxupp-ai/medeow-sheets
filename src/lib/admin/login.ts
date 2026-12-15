/**
 * ขั้นตอนล็อกอินหลังบ้าน (รหัสผ่าน แล้วตามด้วยรหัส 6 หลัก) แบบไม่ผูกกับ Supabase โดยตรง
 * ของจริงต่อ Supabase ที่ src/pages/api/admin/auth/* ของปลอมอยู่ในเทสต์
 *
 * กันเดารหัส 3 ชั้น:
 *   1. ADMIN_LIMITER: ไม่เกิน 30 คำขอ/นาที/IP (ใน guardAdminRequest)
 *   2. หน่วงเวลาเพิ่มขึ้นทุกครั้งที่ผิดจาก IP เดิมใน 15 นาที: 1, 2, 4, 8 วินาที แล้วค้างที่ 10 วินาที
 *   3. ผิดครบ 10 ครั้งใน 15 นาที → ไม่ตรวจรหัสเลย จนกว่าจะพ้น 15 นาที
 * นับจาก audit_log (Worker หลายตัวไม่มีหน่วยความจำร่วมกัน) และ Supabase Auth ก็จำกัดจำนวนครั้งอีกชั้น
 *
 * ข้อความผิดพลาดของรหัสผ่านเหมือนกันทุกกรณี (ไม่มีอีเมลนี้ / รหัสผิด / ไม่ใช่แอดมิน)
 * คนร้ายจะได้ไม่รู้ว่าอีเมลไหนมีบัญชี
 */
import { z } from 'zod';
import { ADMIN_PATHS } from './access';

export const LOGIN_MESSAGES = {
  invalid: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  invalidCode: 'รหัส 6 หลักไม่ถูกต้องหรือหมดเวลาแล้ว กรุณาใส่รหัสล่าสุดในแอป',
  locked: 'ลองผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่',
  unavailable: 'ระบบล็อกอินขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้งในอีกสักครู่',
  sessionGone: 'กรุณาล็อกอินใหม่อีกครั้ง',
  noFactor: 'ไม่พบการตั้งค่ารหัส 6 หลัก กรุณาโหลดหน้าตั้งค่าใหม่แล้วสแกน QR อีกครั้ง',
} as const;

export const FAILED_ATTEMPT_ACTIONS = ['admin.login.failed', 'admin.mfa.failed'] as const;
export type FailedAttemptAction = (typeof FAILED_ATTEMPT_ACTIONS)[number];

export const FAILURE_WINDOW_MS = 15 * 60_000;
export const LOCK_AFTER_FAILURES = 10;
export const MAX_DELAY_MS = 10_000;

/** หน่วงกี่มิลลิวินาทีก่อนตรวจรหัส เมื่อ IP นี้ผิดมาแล้ว failures ครั้ง */
export function failureDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(1000 * 2 ** (failures - 1), MAX_DELAY_MS);
}

/** ปิดอีเมลบางส่วนก่อนเก็บใน log เช่น owner@gmail.com → ow***@gmail.com */
export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase().slice(0, 254);
  const at = clean.lastIndexOf('@');
  if (at <= 0) return '***';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

/* ---------------------------------------------------------------------------
 * zod (กติกาข้อ 4)
 * ------------------------------------------------------------------------- */

/** รหัสผ่านไม่ตัดช่องว่าง/ไม่แปลงอะไร (ต้องส่งให้ Supabase ตามที่พิมพ์) ตรวจแค่ชนิดและความยาว */
export const adminLoginSchema = z.object({
  email: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.string({ error: LOGIN_MESSAGES.invalid }).min(3).max(254).pipe(z.email({ error: 'รูปแบบอีเมลไม่ถูกต้อง' })),
  ),
  password: z.string({ error: 'กรุณากรอกรหัสผ่าน' }).min(1, { error: 'กรุณากรอกรหัสผ่าน' }).max(200, {
    error: LOGIN_MESSAGES.invalid,
  }),
});

/** รหัส 6 หลักจากแอป (ยอมให้พิมพ์เว้นวรรคกลางได้ เช่น "123 456") */
export const totpCodeSchema = z.object({
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/[\s-]/g, '') : v),
    z.string({ error: 'กรุณาใส่รหัส 6 หลัก' }).regex(/^\d{6}$/, { error: 'กรุณาใส่รหัสเป็นตัวเลข 6 หลัก' }),
  ),
});

/* ---------------------------------------------------------------------------
 * ขั้นที่ 1: รหัสผ่าน
 * ------------------------------------------------------------------------- */

export interface AttemptDeps {
  countRecentFailures(ipHash: string, sinceIso: string): Promise<number>;
  recordFailure(attempt: {
    action: FailedAttemptAction;
    userId: string | null;
    ipHash: string;
    reason: string;
    email?: string;
  }): Promise<void>;
  sleep(ms: number): Promise<void>;
  now?(): number;
}

export interface PasswordLoginDeps extends AttemptDeps {
  /** คืน userId ถ้ารหัสถูก, null ถ้าอีเมล/รหัสผิด, โยน error ถ้าระบบล่ม */
  signIn(email: string, password: string): Promise<string | null>;
  isAdminAccount(userId: string): Promise<boolean>;
  hasVerifiedTotp(): Promise<boolean>;
  /** ลบ session ที่เพิ่งได้ (ใช้เมื่อไม่ใช่แอดมิน) */
  signOut(): Promise<void>;
}

export type AttemptResult =
  | { ok: true; redirect: string }
  | { ok: false; kind: 'invalid' | 'locked' };

async function checkLock(ipHash: string, deps: AttemptDeps): Promise<'locked' | number> {
  const now = deps.now?.() ?? Date.now();
  const failures = await deps.countRecentFailures(ipHash, new Date(now - FAILURE_WINDOW_MS).toISOString());
  if (failures >= LOCK_AFTER_FAILURES) return 'locked';
  return failures;
}

export async function attemptPasswordLogin(
  input: { email: string; password: string; ipHash: string },
  deps: PasswordLoginDeps,
): Promise<AttemptResult> {
  const lock = await checkLock(input.ipHash, deps);
  if (lock === 'locked') return { ok: false, kind: 'locked' };
  await deps.sleep(failureDelayMs(lock));

  const userId = await deps.signIn(input.email, input.password);
  if (!userId) {
    await deps.recordFailure({
      action: 'admin.login.failed',
      userId: null,
      ipHash: input.ipHash,
      reason: 'bad_credentials',
      email: input.email,
    });
    return { ok: false, kind: 'invalid' };
  }

  if (!(await deps.isAdminAccount(userId))) {
    await deps.signOut();
    await deps.recordFailure({
      action: 'admin.login.failed',
      userId,
      ipHash: input.ipHash,
      reason: 'not_admin',
      email: input.email,
    });
    return { ok: false, kind: 'invalid' };
  }

  return {
    ok: true,
    redirect: (await deps.hasVerifiedTotp()) ? ADMIN_PATHS.mfaVerify : ADMIN_PATHS.mfaSetup,
  };
}

/* ---------------------------------------------------------------------------
 * ขั้นที่ 2: รหัส 6 หลัก
 * ------------------------------------------------------------------------- */

export interface TotpDeps extends AttemptDeps {
  /** factor ที่จะใช้ตรวจ: verified อันแรก หรือ (ตอนตั้งค่าครั้งแรก) unverified อันล่าสุด */
  findFactorId(): Promise<string | null>;
  /** true = รหัสถูก (session กลายเป็น aal2 แล้ว), false = รหัสผิด/หมดเวลา, โยน error ถ้าระบบล่ม */
  verify(factorId: string, code: string): Promise<boolean>;
}

export type TotpResult =
  | { ok: true; redirect: string }
  | { ok: false; kind: 'invalid' | 'locked' | 'no-factor' };

export async function attemptTotp(
  input: { code: string; userId: string; ipHash: string },
  deps: TotpDeps,
): Promise<TotpResult> {
  const lock = await checkLock(input.ipHash, deps);
  if (lock === 'locked') return { ok: false, kind: 'locked' };
  await deps.sleep(failureDelayMs(lock));

  const factorId = await deps.findFactorId();
  if (!factorId) return { ok: false, kind: 'no-factor' };

  if (!(await deps.verify(factorId, input.code))) {
    await deps.recordFailure({
      action: 'admin.mfa.failed',
      userId: input.userId,
      ipHash: input.ipHash,
      reason: 'bad_code',
    });
    return { ok: false, kind: 'invalid' };
  }
  return { ok: true, redirect: ADMIN_PATHS.home };
}

export const sleep = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
