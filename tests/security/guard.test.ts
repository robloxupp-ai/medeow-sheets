import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { guardForm, hashIp, MESSAGES, type FormResponseBody } from '../../src/lib/security/guard';
import type { SecurityConfig } from '../../src/lib/security/config.server';
import { createMemoryLimiter, type RateLimiter } from '../../src/lib/security/rate-limit';
import { checkUploadedFile } from '../../src/lib/security/files';
import { consentSchema, emailSchema, longTextSchema, nameSchema } from '../../src/lib/security/validate';

const SITE = 'https://shop.example';
const config: SecurityConfig = {
  siteOrigin: SITE,
  turnstileSecret: 'live-secret-for-tests',
  ipHashSalt: 'salt-for-tests',
  isDev: false,
};

const schema = z.object({
  name: nameSchema,
  email: emailSchema,
  message: longTextSchema({ required: false }),
  consent: consentSchema,
});

const validFields = {
  name: 'สมชาย ใจดี',
  email: 'Somchai@Example.com',
  message: 'อยากได้เทมเพลตรายงาน',
  consent: 'on',
  'cf-turnstile-response': 'token-ok',
};

function allowAll(): RateLimiter {
  return { limit: async () => ({ success: true }) };
}

/** siteverify ปลอม ตอบสำเร็จพร้อม hostname ของเว็บ */
function siteverifyOk(hostname = 'shop.example') {
  return vi.fn(async () => Response.json({ success: true, hostname, 'error-codes': [] }));
}

function makeRequest(
  fields: Record<string, string | Blob>,
  init: { origin?: string | null; ip?: string; method?: string; multipart?: boolean } = {},
): Request {
  const { origin = SITE, ip = '203.0.113.7', method = 'POST', multipart = false } = init;
  const headers = new Headers({ 'CF-Connecting-IP': ip });
  if (origin) headers.set('Origin', origin);

  if (method !== 'POST') return new Request(`${SITE}/api/test`, { method, headers });

  if (multipart) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return new Request(`${SITE}/api/test`, { method, headers, body: form });
  }
  const body = new URLSearchParams(fields as Record<string, string>);
  headers.set('Content-Type', 'application/x-www-form-urlencoded');
  return new Request(`${SITE}/api/test`, { method, headers, body });
}

async function bodyOf(response: Response): Promise<FormResponseBody> {
  return (await response.json()) as FormResponseBody;
}

describe('guardForm', () => {
  it('กรณีปกติ: ผ่านทุกด่าน คืนข้อมูลที่ตรวจแล้ว + ip_hash', async () => {
    const fetchImpl = siteverifyOk();
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), { config, fetchImpl });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      name: 'สมชาย ใจดี',
      email: 'somchai@example.com',
      message: 'อยากได้เทมเพลตรายงาน',
      consent: true,
    });
    expect(result.ipHash).toBe(await hashIp('203.0.113.7', 'salt-for-tests'));
    expect(result.ipHash).toMatch(/^[0-9a-f]{64}$/);

    // ส่ง secret, token และ remoteip ไป siteverify
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [, requestInit] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const sent = requestInit.body as URLSearchParams;
    expect(sent.get('secret')).toBe('live-secret-for-tests');
    expect(sent.get('response')).toBe('token-ok');
    expect(sent.get('remoteip')).toBe('203.0.113.7');
  });

  it('ไม่มีโทเคน Turnstile → 400 และไม่เรียก siteverify', async () => {
    const fetchImpl = siteverifyOk();
    const { 'cf-turnstile-response': _omit, ...fields } = validFields;
    const result = await guardForm(makeRequest(fields), schema, allowAll(), { config, fetchImpl });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    expect((await bodyOf(result.response)).message).toBe(MESSAGES.noToken);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('โทเคนไม่ผ่าน (siteverify ตอบ success: false) → 403', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ success: false, 'error-codes': ['invalid-input-response'] }),
    );
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), { config, fetchImpl });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it('hostname จาก siteverify ไม่ตรงกับเว็บ → 403', async () => {
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), {
      config,
      fetchImpl: siteverifyOk('evil.example'),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it('siteverify ล่ม → ปฏิเสธ (fail closed) 503 พร้อมข้อความให้ลองใหม่', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('network down');
    });
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), { config, fetchImpl });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(503);
    expect((await bodyOf(result.response)).message).toBe(MESSAGES.unavailable);
  });

  it('siteverify ตอบช้าเกิน timeout → 503', async () => {
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const { verifyTurnstile } = await import('../../src/lib/security/turnstile');
    const result = await verifyTurnstile({
      token: 't',
      secret: 's',
      expectedHostnames: ['shop.example'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 20,
    });
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('Origin ผิด (เว็บอื่นแอบส่งฟอร์ม) → 403', async () => {
    const fetchImpl = siteverifyOk();
    const result = await guardForm(
      makeRequest(validFields, { origin: 'https://evil.example' }),
      schema,
      allowAll(),
      { config, fetchImpl },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(403);
    expect((await bodyOf(result.response)).message).toBe(MESSAGES.origin);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('ไม่มี Origin header → 403', async () => {
    const result = await guardForm(makeRequest(validFields, { origin: null }), schema, allowAll(), {
      config,
      fetchImpl: siteverifyOk(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it('method ไม่ใช่ POST → 405', async () => {
    const result = await guardForm(makeRequest({}, { method: 'GET' }), schema, allowAll(), { config });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(405);
  });

  it('เกิน rate limit → 429 (ครั้งที่ 6 ภายใน 60 วินาที)', async () => {
    const limiter = createMemoryLimiter({ limit: 5, period: 60 });
    const fetchImpl = siteverifyOk();
    for (let i = 0; i < 5; i++) {
      const ok = await guardForm(makeRequest(validFields), schema, limiter, { config, fetchImpl });
      expect(ok.ok).toBe(true);
    }
    const result = await guardForm(makeRequest(validFields), schema, limiter, { config, fetchImpl });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get('Retry-After')).toBe('60');
    // ข้อความไทยสุภาพ
    const body = await bodyOf(result.response);
    expect(body.ok).toBe(false);
    expect(body.message).toBe('ส่งบ่อยเกินไป กรุณารอประมาณ 1 นาทีแล้วลองใหม่');

    // IP อื่นยังส่งได้
    const other = await guardForm(makeRequest(validFields, { ip: '198.51.100.9' }), schema, limiter, {
      config,
      fetchImpl,
    });
    expect(other.ok).toBe(true);
  });

  it('ไม่มี rate limiter บนเว็บจริง → ปฏิเสธ 503', async () => {
    const result = await guardForm(makeRequest(validFields), schema, null, { config, fetchImpl: siteverifyOk() });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(503);
  });

  it('ช่องดักบอทมีค่า → ตอบสำเร็จปลอม (200) แต่ไม่คืนข้อมูลให้บันทึก และไม่เรียก siteverify', async () => {
    const fetchImpl = siteverifyOk();
    const result = await guardForm(
      makeRequest({ ...validFields, website: 'http://spam.example' }),
      schema,
      allowAll(),
      { config, fetchImpl },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(200);
    expect((await bodyOf(result.response)).ok).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('ข้อมูลยาวเกิน (ชื่อ 101 ตัว, ข้อความ 2001 ตัว) → 400 พร้อม error รายช่อง', async () => {
    const result = await guardForm(
      makeRequest({ ...validFields, name: 'ก'.repeat(101), message: 'a'.repeat(2001) }),
      schema,
      allowAll(),
      { config, fetchImpl: siteverifyOk() },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    const body = await bodyOf(result.response);
    expect(body.fieldErrors?.name).toContain('100');
    expect(body.fieldErrors?.message).toContain('2,000');
  });

  it('คำขอใหญ่เกินกำหนด (เกิน 64 KB) → 400 ก่อนเรียก siteverify', async () => {
    const fetchImpl = siteverifyOk();
    const result = await guardForm(
      makeRequest({ ...validFields, message: 'x'.repeat(70 * 1024) }),
      schema,
      allowAll(),
      { config, fetchImpl },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    expect((await bodyOf(result.response)).message).toBe(MESSAGES.tooLarge);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('ข้อความไทยยาว 2,001 ตัว (ไม่ถึงขนาดคำขอสูงสุด) ได้ error รายช่อง ไม่ใช่ error รวม', async () => {
    const result = await guardForm(
      makeRequest({ ...validFields, message: 'ก'.repeat(2001) }),
      schema,
      allowAll(),
      { config, fetchImpl: siteverifyOk() },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    expect((await bodyOf(result.response)).fieldErrors?.message).toContain('2,000');
  });

  it('ข้อมูลชนิดผิด (JSON ส่งตัวเลข/object/array แทนข้อความ) → 400', async () => {
    const headers = new Headers({
      'CF-Connecting-IP': '203.0.113.7',
      Origin: SITE,
      'Content-Type': 'application/json',
    });
    const request = new Request(`${SITE}/api/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: { toString: 'x' },
        email: ['a@b.co', 'c@d.co'],
        message: 12345,
        consent: 'on',
        'cf-turnstile-response': 'token-ok',
      }),
    });
    const result = await guardForm(request, schema, allowAll(), { config, fetchImpl: siteverifyOk() });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    const body = await bodyOf(result.response);
    expect(body.fieldErrors).toEqual({
      name: 'รูปแบบข้อมูลไม่ถูกต้อง',
      email: 'รูปแบบข้อมูลไม่ถูกต้อง',
      message: 'รูปแบบข้อมูลไม่ถูกต้อง',
    });
  });

  it('ช่องเดียวกันส่งมาหลายค่าในฟอร์ม (name=a&name=b) → 400', async () => {
    const body = new URLSearchParams(validFields);
    body.append('name', 'ซ้ำ');
    const request = new Request(`${SITE}/api/test`, {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '203.0.113.7',
        Origin: SITE,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });
    const result = await guardForm(request, schema, allowAll(), { config, fetchImpl: siteverifyOk() });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(400);
  });

  it('รูปแบบ body ที่ไม่รองรับ / JSON เสีย → 400', async () => {
    for (const [type, raw] of [
      ['text/plain', 'name=a'],
      ['application/json', '{"name": '],
      ['application/json', '[1,2,3]'],
    ]) {
      const request = new Request(`${SITE}/api/test`, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.7', Origin: SITE, 'Content-Type': type },
        body: raw,
      });
      const result = await guardForm(request, schema, allowAll(), { config, fetchImpl: siteverifyOk() });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.response.status).toBe(400);
      expect((await bodyOf(result.response)).message).toBe(MESSAGES.badBody);
    }
  });

  it('คำตอบ 400 ทุกแบบไม่บอกรายละเอียดภายใน (ชื่อตาราง, zod, stack, ชนิดข้อมูลภายใน)', async () => {
    const cases = [
      makeRequest({ ...validFields, name: 'ก'.repeat(101) }),
      makeRequest({ ...validFields, email: 'bad' }),
      makeRequest({ ...validFields, message: 'x'.repeat(70 * 1024) }),
      makeRequest({ name: 'a', 'cf-turnstile-response': '' }),
    ];
    for (const request of cases) {
      const result = await guardForm(request, schema, allowAll(), { config, fetchImpl: siteverifyOk() });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.response.status).toBe(400);
      // ตรวจเฉพาะข้อความที่ลูกค้าเห็น (message + ข้อความใต้แต่ละช่อง) และไม่มี key อื่นหลุดมา
      const body = await bodyOf(result.response);
      expect(Object.keys(body).sort()).toEqual(
        body.fieldErrors ? ['fieldErrors', 'message', 'ok'] : ['message', 'ok'],
      );
      for (const text of [body.message, ...Object.values(body.fieldErrors ?? {})]) {
        expect(text).not.toMatch(
          /zod|invalid_type|too_big|too_small|expected|received|stack|error|supabase|table|undefined|null|\[object/i,
        );
        expect(text).toMatch(/[฀-๿]/); // เป็นข้อความภาษาไทย
      }
    }
  });

  it('อีเมลผิดรูปแบบ → 400 พร้อม error ที่ช่อง email', async () => {
    const result = await guardForm(
      makeRequest({ ...validFields, email: 'somchai@@example' }),
      schema,
      allowAll(),
      { config, fetchImpl: siteverifyOk() },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    expect((await bodyOf(result.response)).fieldErrors?.email).toBe(
      'รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.com',
    );
  });

  it('ไม่ติ๊กยินยอม → 400', async () => {
    const { consent: _omit, ...fields } = validFields;
    const result = await guardForm(makeRequest(fields), schema, allowAll(), { config, fetchImpl: siteverifyOk() });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect((await bodyOf(result.response)).fieldErrors?.consent).toBeDefined();
  });

  it('ไฟล์ปลอม (โปรแกรม .exe ตั้งชื่อเป็น .jpg) ส่งผ่านฟอร์ม multipart → ตรวจไฟล์แล้วไม่ผ่าน', async () => {
    const exe = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0])], 'slip.jpg', {
      type: 'image/jpeg',
    });
    const fileSchema = z.object({ slip: z.instanceof(Blob) });
    const result = await guardForm(
      makeRequest({ slip: exe, 'cf-turnstile-response': 'token-ok' }, { multipart: true }),
      fileSchema,
      allowAll(),
      { config, fetchImpl: siteverifyOk(), maxBodyBytes: 6 * 1024 * 1024 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const check = await checkUploadedFile(result.data.slip);
    expect(check.ok).toBe(false);
  });

  it('ยังไม่ได้ตั้ง TURNSTILE_SECRET_KEY / IP_HASH_SALT → ปฏิเสธ 503', async () => {
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), {
      config: { ...config, turnstileSecret: '' },
      fetchImpl: siteverifyOk(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(503);
  });

  it('ใช้ secret ทดสอบของ Cloudflare บนเว็บจริง → ปฏิเสธ 503', async () => {
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), {
      config: { ...config, turnstileSecret: '1x0000000000000000000000000000000AA' },
      fetchImpl: siteverifyOk('example.com'),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(503);
  });

  it('ข้อความ error ไม่บอกรายละเอียดภายใน', async () => {
    const result = await guardForm(makeRequest(validFields), schema, allowAll(), {
      config,
      fetchImpl: vi.fn(async () => Response.json({ success: false, 'error-codes': ['invalid-input-secret'] })),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const text = await result.response.text();
    expect(text).not.toMatch(/secret|siteverify|turnstile|zod|stack/i);
  });
});
