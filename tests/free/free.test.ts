import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { guardForm } from '../../src/lib/security/guard';
import type { SecurityConfig } from '../../src/lib/security/config.server';
import { freeSignupSchema, unsubscribeSchema } from '../../src/lib/free/schemas';
import {
  MAX_FREE_SIGNUPS_PER_IP_PER_DAY,
  normalizeTemplateUrl,
  submitFreeSignup,
} from '../../src/lib/free/service';
import { createSupabaseFreeRepository, markUnsubscribed } from '../../src/lib/free/repository.server';
import {
  createUnsubscribeToken,
  createUnsubscribeUrl,
  verifyUnsubscribeToken,
} from '../../src/lib/unsubscribe';

/* ----------------------------------------------------------------------------
 * ตารางปลอมของ free_signups ที่ทำตัวเหมือน Postgres + PostgREST:
 * - email unique (ซ้ำ = error 23505 ถ้า insert ตรงๆ)
 * - upsert(onConflict: 'email') = อัปเดตเฉพาะคอลัมน์ที่ส่งมา คอลัมน์อื่นคงค่าเดิม
 * ใช้ทดสอบ repository.server.ts ตัวจริง (ส่งตัวปลอมแทน Supabase client)
 * -------------------------------------------------------------------------- */

type Row = Record<string, unknown> & { id: string; email: string; created_at: string };

function fakeDb(options: { templateUrl?: unknown } = {}) {
  const rows: Row[] = [];
  let seq = 0;
  const upsertCalls: { row: Record<string, unknown>; opts: Record<string, unknown> | undefined }[] = [];

  const freeSignups = {
    upsert(row: Record<string, unknown>, opts?: Record<string, unknown>) {
      upsertCalls.push({ row, opts });
      const existing = rows.find((r) => r.email === row.email);
      if (existing && opts?.onConflict === 'email' && !opts.ignoreDuplicates) {
        Object.assign(existing, row);
        return Promise.resolve({ error: null });
      }
      if (existing) return Promise.resolve({ error: { code: '23505', message: 'duplicate key' } });
      seq += 1;
      rows.push({
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        consent_marketing: false,
        unsubscribed_at: null,
        created_at: new Date().toISOString(),
        ...row,
      } as Row);
      return Promise.resolve({ error: null });
    },
    select() {
      const filters: ((r: Row) => boolean)[] = [];
      const chain = {
        eq(column: string, value: unknown) {
          filters.push((r) => r[column] === value);
          return chain;
        },
        gte(column: string, value: string) {
          filters.push((r) => String(r[column]) >= value);
          return chain;
        },
        then(resolve: (v: { count: number; error: null }) => void) {
          resolve({ count: rows.filter((r) => filters.every((f) => f(r))).length, error: null });
        },
      };
      return chain;
    },
    update(values: Record<string, unknown>) {
      const filters: ((r: Row) => boolean)[] = [];
      const chain = {
        eq(column: string, value: unknown) {
          filters.push((r) => r[column] === value);
          return chain;
        },
        is(column: string, value: null) {
          filters.push((r) => r[column] === value);
          return chain;
        },
        then(resolve: (v: { error: null }) => void) {
          for (const r of rows.filter((row) => filters.every((f) => f(row)))) Object.assign(r, values);
          resolve({ error: null });
        },
      };
      return chain;
    },
  };

  const settings = {
    select() {
      return {
        eq() {
          return {
            maybeSingle: async () => ({
              data: options.templateUrl === undefined ? null : { value: options.templateUrl },
              error: null,
            }),
          };
        },
      };
    },
  };

  const db = {
    from(table: string) {
      if (table === 'free_signups') return freeSignups;
      if (table === 'settings') return settings;
      throw new Error(`unexpected table ${table}`);
    },
  } as unknown as SupabaseClient;

  return { db, rows, upsertCalls };
}

const IP = 'a'.repeat(64);

async function signUp(repoDb: SupabaseClient, input: Record<string, unknown>, ipHash = IP) {
  const parsed = freeSignupSchema.parse(input);
  return submitFreeSignup(createSupabaseFreeRepository(repoDb), { ...parsed, ipHash });
}

/* ----------------------------------------------------------------------------
 * schema
 * -------------------------------------------------------------------------- */

describe('ฟอร์มรับของฟรี: schema', () => {
  it('ไม่ติ๊กยินยอม (ไม่ส่งค่ามา) = false, ติ๊ก ("on") = true', () => {
    expect(freeSignupSchema.parse({ name: 'เมี้ยว', email: 'a@b.co' }).consent_marketing).toBe(false);
    expect(freeSignupSchema.parse({ name: 'เมี้ยว', email: 'a@b.co', consent_marketing: 'on' }).consent_marketing).toBe(
      true,
    );
  });

  it('ค่ายินยอมชนิดแปลกๆ ไม่ผ่าน, อีเมลแปลงเป็นตัวพิมพ์เล็ก, ช่องที่ไม่รู้จักถูกตัดทิ้ง', () => {
    expect(freeSignupSchema.safeParse({ name: 'ก', email: 'a@b.co', consent_marketing: { x: 1 } }).success).toBe(false);
    const parsed = freeSignupSchema.parse({
      name: ' ก ',
      email: ' Name@Example.COM ',
      unsubscribed_at: null,
      id: 'x',
    });
    expect(parsed).toEqual({ name: 'ก', email: 'name@example.com', consent_marketing: false });
  });

  it('ไม่กรอกชื่อ/อีเมลผิดรูปแบบ ไม่ผ่าน', () => {
    expect(freeSignupSchema.safeParse({ name: '', email: 'a@b.co' }).success).toBe(false);
    expect(freeSignupSchema.safeParse({ name: 'ก', email: 'not-an-email' }).success).toBe(false);
  });
});

/* ----------------------------------------------------------------------------
 * อีเมลซ้ำ
 * -------------------------------------------------------------------------- */

describe('ฟอร์มรับของฟรี: อีเมลซ้ำ', () => {
  it('ส่งอีเมลเดิม (ต่างตัวพิมพ์/มีช่องว่าง) 2 ครั้ง → มีแถวเดียวในตาราง และอัปเดตชื่อ', async () => {
    const { db, rows, upsertCalls } = fakeDb();
    await signUp(db, { name: 'คนแรก', email: 'Meow@Example.com' });
    await signUp(db, { name: 'ชื่อใหม่', email: ' meow@example.com ', consent_marketing: 'on' });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: 'meow@example.com', name: 'ชื่อใหม่', consent_marketing: true });
    // ใช้ upsert ตามคอลัมน์ email เสมอ (ไม่ใช่ insert ธรรมดา)
    expect(upsertCalls.every((c) => c.opts?.onConflict === 'email' && c.opts.ignoreDuplicates === false)).toBe(true);
  });

  it('ตอบเหมือนกันทุกกรณี ไม่ว่าอีเมลจะเคยลงชื่อแล้วหรือไม่', async () => {
    const url = 'https://docs.google.com/spreadsheets/d/abc/copy';
    const { db } = fakeDb({ templateUrl: url });
    const first = await signUp(db, { name: 'ก', email: 'same@example.com' });
    const again = await signUp(db, { name: 'ก', email: 'same@example.com' });
    const other = await signUp(db, { name: 'ข', email: 'other@example.com' });
    expect(first).toEqual({ ok: true, templateUrl: url });
    expect(again).toEqual(first);
    expect(other).toEqual(first);
  });

  it('เคยยกเลิกรับข่าวแล้ว: ส่งใหม่แบบไม่ติ๊ก = ยังเป็นยกเลิกอยู่ / ติ๊กยินยอมใหม่ = สมัครรับข่าวอีกครั้ง', async () => {
    const { db, rows } = fakeDb();
    await signUp(db, { name: 'ก', email: 'u@example.com', consent_marketing: 'on' });
    await markUnsubscribed(rows[0].id, new Date('2026-12-15T00:00:00Z'), db);
    expect(rows[0].unsubscribed_at).toBe('2026-12-15T00:00:00.000Z');

    await signUp(db, { name: 'ก', email: 'u@example.com' });
    expect(rows[0]).toMatchObject({ consent_marketing: false, unsubscribed_at: '2026-12-15T00:00:00.000Z' });

    await signUp(db, { name: 'ก', email: 'u@example.com', consent_marketing: 'on' });
    expect(rows[0]).toMatchObject({ consent_marketing: true, unsubscribed_at: null });
    expect(rows).toHaveLength(1);
  });

  it(`ลงชื่อใหม่จากเครือข่ายเดียวกันได้ไม่เกิน ${MAX_FREE_SIGNUPS_PER_IP_PER_DAY} ครั้งต่อวัน`, async () => {
    const { db, rows } = fakeDb();
    for (let i = 0; i < MAX_FREE_SIGNUPS_PER_IP_PER_DAY; i++) {
      expect((await signUp(db, { name: 'ก', email: `n${i}@example.com` })).ok).toBe(true);
    }
    expect(await signUp(db, { name: 'ก', email: 'extra@example.com' })).toEqual({ ok: false, reason: 'limit' });
    expect(rows).toHaveLength(MAX_FREE_SIGNUPS_PER_IP_PER_DAY);
    // เครือข่ายอื่นยังลงชื่อได้
    expect((await signUp(db, { name: 'ก', email: 'extra@example.com' }, 'b'.repeat(64))).ok).toBe(true);
  });
});

/* ----------------------------------------------------------------------------
 * ลิงก์ของฟรี
 * -------------------------------------------------------------------------- */

describe('ฟอร์มรับของฟรี: ลิงก์จาก settings.free_template_url', () => {
  it('ยังไม่ได้ตั้ง (ไม่มีแถว / ค่าว่าง) = null หน้าเว็บจะบอกว่าส่งทางอีเมล', async () => {
    expect(await signUp(fakeDb().db, { name: 'ก', email: 'a@example.com' })).toEqual({ ok: true, templateUrl: null });
    expect(await signUp(fakeDb({ templateUrl: '' }).db, { name: 'ก', email: 'a@example.com' })).toEqual({
      ok: true,
      templateUrl: null,
    });
  });

  it('รับเฉพาะลิงก์ https://docs.google.com/', () => {
    expect(normalizeTemplateUrl('https://docs.google.com/spreadsheets/d/x/copy')).toBe(
      'https://docs.google.com/spreadsheets/d/x/copy',
    );
    for (const bad of [
      'javascript:alert(1)',
      'http://docs.google.com/x',
      'https://docs.google.com.evil.example/x',
      'https://evil.example/?docs.google.com',
      'ไม่ใช่ลิงก์',
    ]) {
      expect(normalizeTemplateUrl(bad)).toBeNull();
    }
  });

  it('อ่านลิงก์ไม่สำเร็จ: ยังถือว่าลงชื่อสำเร็จ และตอบว่าจะส่งทางอีเมล', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await submitFreeSignup(
      {
        countNewSinceByIp: async () => 0,
        upsertSignup: async () => {},
        getFreeTemplateUrl: async () => {
          throw new Error('db down');
        },
      },
      { name: 'ก', email: 'a@example.com', consent_marketing: false, ipHash: IP },
    );
    expect(result).toEqual({ ok: true, templateUrl: null });
    spy.mockRestore();
  });
});

/* ----------------------------------------------------------------------------
 * guardForm + schema กับฟอร์มจริง
 * -------------------------------------------------------------------------- */

describe('POST /api/free ผ่าน guardForm', () => {
  const SITE = 'https://shop.example';
  const config: SecurityConfig = {
    siteOrigin: SITE,
    turnstileSecret: 'live-secret-for-tests',
    ipHashSalt: 'salt-for-tests',
    isDev: false,
  };
  const fetchImpl = vi.fn(async () =>
    Response.json({ success: true, hostname: 'shop.example', action: 'free', 'error-codes': [] }),
  );
  const allowAll = { limit: async () => ({ success: true }) };

  const request = (body: Record<string, string>) =>
    new Request(`${SITE}/api/free`, {
      method: 'POST',
      headers: { Origin: SITE, 'CF-Connecting-IP': '203.0.113.9' },
      body: new URLSearchParams({ ...body, 'cf-turnstile-response': 'token-ok' }),
    });

  it('ฟอร์มปกติ (ไม่ติ๊กยินยอม) ผ่าน', async () => {
    const result = await guardForm(request({ name: 'ก', email: 'A@Example.com' }), freeSignupSchema, allowAll, {
      config,
      fetchImpl,
      turnstileAction: 'free',
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ name: 'ก', email: 'a@example.com', consent_marketing: false });
  });

  it('อีเมลผิดรูปแบบ → 400 พร้อม error ใต้ช่องอีเมล', async () => {
    const result = await guardForm(request({ name: 'ก', email: 'nope' }), freeSignupSchema, allowAll, {
      config,
      fetchImpl,
      turnstileAction: 'free',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(400);
      expect((await result.response.json()).fieldErrors).toHaveProperty('email');
    }
  });
});

/* ----------------------------------------------------------------------------
 * ลิงก์ยกเลิกรับข่าวสาร
 * -------------------------------------------------------------------------- */

describe('โทเคนยกเลิกรับข่าวสาร (HMAC)', () => {
  const SECRET = 'test-secret-'.padEnd(48, 'x');
  const ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';
  const OTHER_ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6c';

  it('โทเคนจริงใช้ได้ (ตัวพิมพ์ใหญ่ของ id ไม่มีผล)', async () => {
    const token = await createUnsubscribeToken(ID, SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await verifyUnsubscribeToken(ID, token, SECRET)).toBe(true);
    expect(await verifyUnsubscribeToken(ID.toUpperCase(), token, SECRET)).toBe(true);
  });

  it('โทเคนปลอมใช้ไม่ได้: สุ่มเอง, แก้ 1 ตัว, ของแถวอื่น, เซ็นด้วย secret อื่น, รูปแบบผิด', async () => {
    const token = await createUnsubscribeToken(ID, SECRET);
    const flipped = token.slice(0, 10) + (token[10] === 'A' ? 'B' : 'A') + token.slice(11);
    const otherSecret = await createUnsubscribeToken(ID, 'another-secret-'.padEnd(48, 'y'));

    for (const fake of ['A'.repeat(43), flipped, otherSecret, '', 'short', `${token}x`, token.replace(/.$/, '=')]) {
      expect(await verifyUnsubscribeToken(ID, fake, SECRET)).toBe(false);
    }
    // โทเคนของแถว A ใช้ยกเลิกแถว B ไม่ได้
    expect(await verifyUnsubscribeToken(OTHER_ID, token, SECRET)).toBe(false);
    // id ที่ไม่ใช่ uuid
    expect(await verifyUnsubscribeToken('1 or 1=1', token, SECRET)).toBe(false);
  });

  it('ยังไม่ได้ตั้ง secret (หรือสั้นเกินไป) = ไม่สร้าง/ไม่ยอมรับโทเคนเลย', async () => {
    await expect(createUnsubscribeToken(ID, '')).rejects.toThrow();
    await expect(createUnsubscribeToken(ID, 'short')).rejects.toThrow();
    await expect(verifyUnsubscribeToken(ID, 'A'.repeat(43), '')).rejects.toThrow();
    await expect(createUnsubscribeUrl(ID, { baseUrl: 'https://shop.example' })).rejects.toThrow();
  });

  it('createUnsubscribeUrl: ลิงก์มี id และโทเคน ไม่มีอีเมล และตรวจผ่าน schema + verify', async () => {
    const href = await createUnsubscribeUrl(ID.toUpperCase(), { baseUrl: 'https://shop.example', secret: SECRET });
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe('https://shop.example/unsubscribe');
    expect([...url.searchParams.keys()].sort()).toEqual(['id', 't']);
    const parsed = unsubscribeSchema.parse(Object.fromEntries(url.searchParams));
    expect(parsed.id).toBe(ID);
    expect(await verifyUnsubscribeToken(parsed.id, parsed.t, SECRET)).toBe(true);
  });

  it('schema ปฏิเสธค่าจาก URL ที่ผิดรูปแบบ', () => {
    expect(unsubscribeSchema.safeParse({ id: ID }).success).toBe(false);
    expect(unsubscribeSchema.safeParse({ id: 'abc', t: 'A'.repeat(43) }).success).toBe(false);
    expect(unsubscribeSchema.safeParse({ id: ID, t: '<script>' }).success).toBe(false);
    expect(unsubscribeSchema.safeParse({ id: [ID], t: 'A'.repeat(43) }).success).toBe(false);
  });

  it('ยกเลิกแล้วกดซ้ำ: เวลาที่ยกเลิกครั้งแรกไม่ถูกเขียนทับ', async () => {
    const { db, rows } = fakeDb();
    await signUp(db, { name: 'ก', email: 'twice@example.com', consent_marketing: 'on' });
    await markUnsubscribed(rows[0].id, new Date('2026-12-01T00:00:00Z'), db);
    await markUnsubscribed(rows[0].id, new Date('2026-12-20T00:00:00Z'), db);
    expect(rows[0].unsubscribed_at).toBe('2026-12-01T00:00:00.000Z');
  });
});
