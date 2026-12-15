import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import {
  ACCESS_TOKEN_PATTERN,
  constantTimeEqual,
  generateAccessToken,
  generateOrderCode,
  hashAccessToken,
  normalizeOrderCode,
  ORDER_CODE_PATTERN,
  pickUniqueAmount,
  verifyAccessToken,
} from '../../src/lib/orders/codes';
import { describeStatus, formatSatangExact } from '../../src/lib/orders/format';
import { createOrderSchema, orderLookupSchema, slipUploadSchema } from '../../src/lib/orders/schemas';
import {
  attachSlip,
  cancelExpiredOrders,
  createOrder,
  lookupOrderStatus,
  MAX_AWAITING_PER_IP,
  MAX_SLIP_UPLOADS,
  openCustomerOrder,
} from '../../src/lib/orders/service';
import { buildPromptPayPayload, promptPayQrDataUrl, renderQrSvg } from '../../src/lib/orders/promptpay.server';
import { guardForm } from '../../src/lib/security/guard';
import { createMemoryLimiter, LIMITS } from '../../src/lib/security/rate-limit';
import { createFakeRepo } from './fake-repo';

const NOW = new Date('2026-12-15T03:00:00Z');
const now = () => NOW;
const IP = 'a'.repeat(64);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const pngFile = () => new File([PNG], 'slip.png', { type: 'image/png' });

function setup() {
  const { repo, state } = createFakeRepo(now);
  state.products.set('weekly-report', {
    id: 'p1',
    name: 'รายงานประจำสัปดาห์',
    priceSatang: 19900,
    status: 'available',
  });
  return { repo, state };
}

async function newOrder(repo: ReturnType<typeof setup>['repo'], email = 'mana@example.com', ipHash = IP) {
  const result = await createOrder(repo, { slug: 'weekly-report', name: 'มานะ', email, ipHash }, { now });
  if (!result.ok) throw new Error(`create failed: ${result.reason}`);
  return result;
}

// ---------------------------------------------------------------------------
describe('รหัสออร์เดอร์และโทเคน', () => {
  it('รหัสตรงรูปแบบ MS-XXXXX และไม่มีตัว 0 O 1 I L U', () => {
    for (let i = 0; i < 500; i += 1) {
      const code = generateOrderCode();
      expect(code).toMatch(ORDER_CODE_PATTERN);
      expect(code.slice(3)).not.toMatch(/[01OILU]/);
    }
  });

  it('พิมพ์รหัสตัวเล็ก/ไม่มีขีด/ไม่มี MS- ก็อ่านได้', () => {
    expect(normalizeOrderCode(' ms-7k3q9 ')).toBe('MS-7K3Q9');
    expect(normalizeOrderCode('7k3q9')).toBe('MS-7K3Q9');
    expect(normalizeOrderCode('MS7K3Q9')).toBe('MS-7K3Q9');
  });

  it('โทเคนสุ่มยาว 43 ตัว ไม่ซ้ำกัน และเก็บเป็นแฮช hex 64 ตัว', async () => {
    const a = generateAccessToken();
    const b = generateAccessToken();
    expect(a).toMatch(ACCESS_TOKEN_PATTERN);
    expect(a).not.toBe(b);
    expect(await hashAccessToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('โทเคนผิด / ผิดรูป / ไม่ส่งมา = ไม่ผ่าน', async () => {
    const token = generateAccessToken();
    const hash = await hashAccessToken(token);
    expect(await verifyAccessToken(token, hash)).toBe(true);
    expect(await verifyAccessToken(generateAccessToken(), hash)).toBe(false);
    expect(await verifyAccessToken(`${token.slice(0, -1)}x`, hash)).toBe(false);
    expect(await verifyAccessToken('', hash)).toBe(false);
    expect(await verifyAccessToken(null, hash)).toBe(false);
    expect(await verifyAccessToken(hash, hash)).toBe(false); // เอาแฮชในฐานข้อมูลมาใช้แทนโทเคนไม่ได้
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('ยอดเงินไม่ซ้ำ', () => {
  it('เศษสตางค์อยู่ระหว่าง 1–99 และไม่ชนยอดที่ค้างอยู่', () => {
    const taken = new Set<number>();
    for (let i = 0; i < 99; i += 1) {
      const amount = pickUniqueAmount(19900, taken);
      expect(amount).not.toBeNull();
      expect(amount!).toBeGreaterThanOrEqual(19901);
      expect(amount!).toBeLessThanOrEqual(19999);
      expect(taken.has(amount!)).toBe(false);
      taken.add(amount!);
    }
    // ครบ 99 แบบแล้ว ไม่มีที่ว่าง
    expect(pickUniqueAmount(19900, taken)).toBeNull();
  });

  it('สร้างหลายออร์เดอร์ราคาเดียวกัน ยอดไม่ซ้ำกันเลย', async () => {
    const { repo, state } = setup();
    for (let i = 0; i < 40; i += 1) await newOrder(repo, `u${i}@example.com`, i.toString(16).padStart(64, '0'));
    const amounts = state.orders.map((o) => o.amountSatang);
    expect(new Set(amounts).size).toBe(amounts.length);
  });

  it('ถ้าบันทึกแล้วชน unique (มีคนสั่งพร้อมกัน) ลองใหม่ด้วยยอด/รหัสใหม่', async () => {
    const { repo, state } = setup();
    state.forceInsertOutcomes.push('duplicate_amount', 'duplicate_code');
    const result = await newOrder(repo);
    expect(result.code).toMatch(ORDER_CODE_PATTERN);
    expect(state.insertCalls).toHaveLength(3);
    // ชนรหัส → รอบถัดไปใช้รหัสใหม่
    expect(state.insertCalls[2].code).not.toBe(state.insertCalls[1].code);
    expect(state.orders).toHaveLength(1);
  });

  it('2 ออร์เดอร์ที่สั่งพร้อมกันพอดี (สุ่มได้ยอดเดียวกัน) สุดท้ายได้ยอดไม่ซ้ำกัน', async () => {
    const { repo, state } = setup();
    // จำลองว่าทั้งสองคำขออ่านรายการยอดที่ใช้แล้วพร้อมกัน ก่อนอีกฝั่งบันทึก และเหลือยอดว่างแค่ 199.50
    const realList = repo.listPendingAmounts.bind(repo);
    let staleReads = 2;
    repo.listPendingAmounts = async (min, max) => {
      if (staleReads > 0) {
        staleReads -= 1;
        const all: number[] = [];
        for (let a = min; a <= max; a += 1) if (a !== 19950) all.push(a);
        return all;
      }
      return realList(min, max);
    };

    const [a, b] = await Promise.all([
      createOrder(repo, { slug: 'weekly-report', name: 'ก', email: 'a@example.com', ipHash: IP }, { now }),
      createOrder(repo, { slug: 'weekly-report', name: 'ข', email: 'b@example.com', ipHash: IP }, { now }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    const amounts = state.orders.map((o) => o.amountSatang);
    expect(amounts).toHaveLength(2);
    expect(amounts).toContain(19950);
    expect(new Set(amounts).size).toBe(2);
    // คำขอที่ช้ากว่าชน unique ครั้งหนึ่ง แล้วลองใหม่ด้วยยอดอื่น
    expect(state.insertCalls.filter((call) => call.amountSatang === 19950)).toHaveLength(2);
  });

  it('ยอดของออร์เดอร์ที่ยกเลิกแล้ว ใช้ซ้ำได้', async () => {
    const { repo, state } = setup();
    const taken: number[] = [];
    for (let extra = 1; extra <= 99; extra += 1) taken.push(19900 + extra);
    // ค้างครบ 99 ยอด → ร้านแจ้งว่ายุ่ง
    taken.forEach((amount, i) =>
      state.orders.push({
        ...state.orders[0],
        id: `x${i}`,
        code: `MS-2222${'23456789ABCDEFGHJKMNPQRSTVWXYZ'[i % 30]}`,
        accessTokenHash: '0'.repeat(64),
        productName: 'x',
        productId: 'p1',
        amountSatang: amount,
        customerName: 'x',
        customerEmail: 'x@example.com',
        ipHash: `${i}`.padStart(64, '0'),
        status: 'awaiting_payment',
        slipPath: null,
        slipUploadCount: 0,
        transferAt: null,
        rejectReason: null,
        createdAt: new Date(NOW.getTime() - 25 * 3_600_000),
      }),
    );
    expect(await createOrder(repo, { slug: 'weekly-report', name: 'a', email: 'a@example.com', ipHash: IP }, { now }))
      .toEqual({ ok: false, reason: 'busy' });
    // cron ยกเลิกของที่เกิน 24 ชม. → สั่งได้อีก
    expect(await cancelExpiredOrders(repo, { now })).toBe(99);
    expect((await createOrder(repo, { slug: 'weekly-report', name: 'a', email: 'a@example.com', ipHash: IP }, { now })).ok)
      .toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('ราคาจากฐานข้อมูล', () => {
  it('ช่องราคาที่เบราว์เซอร์แอบส่งมาถูกตัดทิ้งตั้งแต่ zod', () => {
    const parsed = createOrderSchema.parse({
      slug: 'weekly-report',
      name: 'มานะ',
      email: 'Mana@Example.com',
      consent: 'on',
      price: '1',
      price_satang: '100',
      amount_satang: '1',
    });
    expect(parsed).toEqual({ slug: 'weekly-report', name: 'มานะ', email: 'mana@example.com', consent: true });
  });

  it('ยอดที่บันทึก = ราคาในฐานข้อมูล + เศษสตางค์ 1–99', async () => {
    const { repo, state } = setup();
    const result = await newOrder(repo);
    expect(result.amountSatang).toBeGreaterThan(19900);
    expect(result.amountSatang).toBeLessThan(20000);
    expect(state.orders[0].amountSatang).toBe(result.amountSatang);
    expect(state.orders[0].productName).toBe('รายงานประจำสัปดาห์');

    // แก้ราคาในฐานข้อมูล → ออร์เดอร์ใหม่ใช้ราคาใหม่ทันที
    state.products.get('weekly-report')!.priceSatang = 29900;
    const next = await newOrder(repo, 'b@example.com');
    expect(next.amountSatang).toBeGreaterThan(29900);
    expect(next.amountSatang).toBeLessThan(30000);
  });

  it('สินค้าไม่ใช่ available หรือร้านปิด → ไม่สร้างออร์เดอร์', async () => {
    const { repo, state } = setup();
    state.products.get('weekly-report')!.status = 'coming_soon';
    expect(await createOrder(repo, { slug: 'weekly-report', name: 'a', email: 'a@example.com', ipHash: IP }))
      .toEqual({ ok: false, reason: 'unavailable' });
    expect(await createOrder(repo, { slug: 'no-such', name: 'a', email: 'a@example.com', ipHash: IP }))
      .toEqual({ ok: false, reason: 'unavailable' });
    state.products.get('weekly-report')!.status = 'available';
    state.settings.shopOpen = false;
    expect(await createOrder(repo, { slug: 'weekly-report', name: 'a', email: 'a@example.com', ipHash: IP }))
      .toEqual({ ok: false, reason: 'closed' });
    expect(state.orders).toHaveLength(0);
  });

  it(`IP เดียวกันมีออร์เดอร์รอโอนได้ไม่เกิน ${MAX_AWAITING_PER_IP} รายการ`, async () => {
    const { repo } = setup();
    for (let i = 0; i < MAX_AWAITING_PER_IP; i += 1) await newOrder(repo, `u${i}@example.com`);
    expect(await createOrder(repo, { slug: 'weekly-report', name: 'a', email: 'a@example.com', ipHash: IP }))
      .toEqual({ ok: false, reason: 'too_many_pending' });
  });
});

// ---------------------------------------------------------------------------
describe('เปิดหน้าออร์เดอร์ด้วยโทเคน', () => {
  it('โทเคนถูก = เปิดได้ / โทเคนผิด, ไม่มีโทเคน, รหัสผิด = ไม่ได้', async () => {
    const { repo } = setup();
    const { code, token } = await newOrder(repo);
    expect(await openCustomerOrder(repo, code, token, { now })).not.toBeNull();
    expect(await openCustomerOrder(repo, code, generateAccessToken(), { now })).toBeNull();
    expect(await openCustomerOrder(repo, code, null, { now })).toBeNull();
    expect(await openCustomerOrder(repo, code, '', { now })).toBeNull();
    expect(await openCustomerOrder(repo, 'MS-22222', token, { now })).toBeNull();
    expect(await openCustomerOrder(repo, "MS-22222' OR 1=1", token, { now })).toBeNull();
  });

  it('รอโอนเกินเวลาที่ตั้งไว้ = ถือว่ายกเลิก แนบสลิปไม่ได้', async () => {
    const { repo } = setup();
    const { code, token } = await newOrder(repo);
    const later = () => new Date(NOW.getTime() + 25 * 3_600_000);
    const opened = await openCustomerOrder(repo, code, token, { now: later });
    expect(opened?.expired).toBe(true);
    expect(opened?.effectiveStatus).toBe('cancelled');
    expect(opened?.canUploadSlip).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('แนบสลิป', () => {
  let ctx: ReturnType<typeof setup> & { code: string; token: string };

  beforeEach(async () => {
    const base = setup();
    const { code, token } = await newOrder(base.repo);
    ctx = { ...base, code, token };
  });

  const transferAt = new Date(NOW.getTime() + 5 * 60_000);
  const at = () => new Date(NOW.getTime() + 10 * 60_000);

  it('รูปจริง → บันทึก ตั้งชื่อไฟล์สุ่ม สถานะเป็น slip_uploaded', async () => {
    const result = await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pngFile(), transferAt }, { now: at });
    expect(result).toEqual({ ok: true, code: ctx.code });
    const order = ctx.state.orders[0];
    expect(order.status).toBe('slip_uploaded');
    expect(order.slipUploadCount).toBe(1);
    expect(order.slipPath).toMatch(/^\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/);
    expect(order.slipPath).not.toContain('slip');
    expect(ctx.state.files.has(order.slipPath!)).toBe(true);
  });

  it('ไฟล์ปลอม (ข้อความเปลี่ยนนามสกุลเป็น .jpg) ถูกปฏิเสธ ไม่บันทึกอะไร', async () => {
    const fake = new File(['<script>alert(1)</script>'], 'slip.jpg', { type: 'image/jpeg' });
    const result = await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: fake, transferAt }, { now: at });
    expect(result).toMatchObject({ ok: false, reason: 'field', field: 'slip' });
    expect(ctx.state.files.size).toBe(0);
    expect(ctx.state.orders[0].status).toBe('awaiting_payment');
  });

  it('โปรแกรม .exe ที่เปลี่ยนชื่อเป็น .jpg ถูกปฏิเสธ (ดูจากไบต์แรก "MZ" ไม่ใช่นามสกุล)', async () => {
    const exe = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0, 0x04, 0, 0, 0, 0xff, 0xff, 0, 0])], 'slip.jpg', {
      type: 'image/jpeg',
    });
    const result = await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: exe, transferAt }, { now: at });
    expect(result).toEqual({
      ok: false,
      reason: 'field',
      field: 'slip',
      message: 'รับเฉพาะไฟล์ JPG, PNG, WEBP กรุณาแนบไฟล์ใหม่',
    });
    expect(ctx.state.files.size).toBe(0);
    expect(ctx.state.orders[0].slipUploadCount).toBe(0);
  });

  it('PDF หรือไฟล์ใหญ่เกิน 5 MB ถูกปฏิเสธ', async () => {
    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])], 'slip.png');
    expect(await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pdf, transferAt }, { now: at }))
      .toMatchObject({ ok: false, reason: 'field', field: 'slip' });
    const big = new File([PNG, new Uint8Array(5 * 1024 * 1024)], 'slip.png');
    expect(await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: big, transferAt }, { now: at }))
      .toMatchObject({ ok: false, reason: 'field', field: 'slip' });
  });

  it('โทเคนผิด → ไม่พบออร์เดอร์ ไม่บันทึกไฟล์', async () => {
    const result = await attachSlip(
      ctx.repo,
      { code: ctx.code, token: generateAccessToken(), file: pngFile(), transferAt },
      { now: at },
    );
    expect(result).toEqual({ ok: false, reason: 'not_found' });
    expect(ctx.state.files.size).toBe(0);
  });

  it(`อัปโหลดซ้ำได้ไม่เกิน ${MAX_SLIP_UPLOADS} ครั้ง และลบไฟล์เก่าทิ้ง`, async () => {
    for (let i = 0; i < MAX_SLIP_UPLOADS; i += 1) {
      const r = await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pngFile(), transferAt }, { now: at });
      expect(r.ok).toBe(true);
    }
    expect(ctx.state.files.size).toBe(1);
    const over = await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pngFile(), transferAt }, { now: at });
    expect(over).toEqual({ ok: false, reason: 'limit' });
  });

  it('วันเวลาโอนก่อนสั่งซื้อนานเกิน หรืออยู่ในอนาคต → แจ้งที่ช่องวันเวลา', async () => {
    const before = new Date(NOW.getTime() - 3 * 3_600_000);
    expect(await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pngFile(), transferAt: before }, { now: at }))
      .toMatchObject({ ok: false, reason: 'field', field: 'transfer_at' });
    const future = new Date(NOW.getTime() + 3 * 3_600_000);
    expect(await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pngFile(), transferAt: future }, { now: at }))
      .toMatchObject({ ok: false, reason: 'field', field: 'transfer_at' });
  });

  it('ออร์เดอร์ที่ตรวจแล้ว/ยกเลิกแล้ว แนบสลิปไม่ได้', async () => {
    ctx.state.orders[0].status = 'verified';
    expect(await attachSlip(ctx.repo, { code: ctx.code, token: ctx.token, file: pngFile(), transferAt }, { now: at }))
      .toEqual({ ok: false, reason: 'not_allowed', status: 'verified' });
  });

  it('schema ของฟอร์มสลิป: ต้องมีไฟล์ โทเคนถูกรูปแบบ และวันเวลา', () => {
    const schema = slipUploadSchema(NOW);
    expect(schema.safeParse({ token: ctx.token, slip: pngFile(), transfer_at: '2026-12-15T10:05' }).success).toBe(true);
    const bad = schema.safeParse({ token: 'abc', slip: 'not-a-file', transfer_at: '' });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues.map((i) => i.path[0]).sort()).toEqual(['slip', 'token', 'transfer_at']);
  });
});

// ---------------------------------------------------------------------------
describe('เช็กสถานะด้วยเลขออร์เดอร์ + อีเมล', () => {
  it('ตรงทั้งคู่ → เห็นสถานะภาษาไทย (อีเมลตัวใหญ่/เล็กไม่มีผล)', async () => {
    const { repo } = setup();
    const { code } = await newOrder(repo);
    const found = await lookupOrderStatus(repo, code, 'MANA@example.com', { now });
    expect(found?.view.label).toBe('รอโอน');
    expect(JSON.stringify(found)).not.toMatch(/docs\.google|token|hash/i);
  });

  it('อีเมลผิด กับ รหัสที่ไม่มี ได้ผลเหมือนกัน (null)', async () => {
    const { repo } = setup();
    const { code } = await newOrder(repo);
    expect(await lookupOrderStatus(repo, code, 'other@example.com', { now })).toBeNull();
    expect(await lookupOrderStatus(repo, 'MS-ZZZZZ', 'mana@example.com', { now })).toBeNull();
    expect(await lookupOrderStatus(repo, 'not-a-code', 'mana@example.com', { now })).toBeNull();
  });

  it('สถานะทุกแบบมีข้อความไทย และ "มีปัญหา" แสดงเหตุผล', () => {
    expect(describeStatus('slip_uploaded').label).toBe('ได้รับสลิปแล้ว รอตรวจ');
    expect(describeStatus('verified').label).toBe('ตรวจแล้ว');
    expect(describeStatus('delivered').label).toBe('ส่งลิงก์แล้ว');
    expect(describeStatus('rejected', 'ยอดไม่ตรง').detail).toBe('เหตุผล: ยอดไม่ตรง');
  });

  it(`เดาเลขออร์เดอร์ถี่ๆ: ครั้งที่ ${LIMITS.LOOKUP_LIMITER.limit + 1} ใน 1 นาที โดน 429 ก่อนถึงฐานข้อมูล`, async () => {
    const limiter = createMemoryLimiter(LIMITS.LOOKUP_LIMITER);
    const statuses: number[] = [];
    for (let i = 0; i <= LIMITS.LOOKUP_LIMITER.limit; i += 1) {
      const request = new Request('https://shop.example/api/order-status', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.example',
          'CF-Connecting-IP': '203.0.113.9',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ code: `MS-2222${i % 8 + 2}`, email: 'guess@example.com', 'cf-turnstile-response': 'ok' }),
      });
      const result = await guardForm(request, orderLookupSchema, limiter, {
        config: { siteOrigin: 'https://shop.example', turnstileSecret: 'secret', ipHashSalt: 'salt', isDev: false },
        fetchImpl: async () => Response.json({ success: true, hostname: 'shop.example', 'error-codes': [] }),
      });
      statuses.push(result.ok ? 200 : result.response.status);
    }
    expect(statuses.slice(0, -1).every((s) => s === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('schema รับเลขออร์เดอร์ตัวเล็กได้ และปฏิเสธรูปแบบแปลก', () => {
    expect(orderLookupSchema.parse({ code: 'ms-7k3q9', email: 'A@B.co' })).toEqual({
      code: 'MS-7K3Q9',
      email: 'a@b.co',
    });
    expect(orderLookupSchema.safeParse({ code: 'MS-00000', email: 'a@b.co' }).success).toBe(false);
    expect(orderLookupSchema.safeParse({ code: { $ne: 1 }, email: 'a@b.co' }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('QR พร้อมเพย์', () => {
  // CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) ตามมาตรฐาน EMVCo เขียนแยกเพื่อตรวจไลบรารี
  function crc16(text: string): string {
    let crc = 0xffff;
    for (const char of text) {
      crc ^= char.charCodeAt(0) << 8;
      for (let i = 0; i < 8; i += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  it('ข้อความใน QR มีเลขพร้อมเพย์ ยอดเงินแบบมีสตางค์ และ CRC ถูกต้อง', () => {
    const payload = buildPromptPayPayload('0812345678', 19937);
    expect(payload).toContain('A000000677010111'); // รหัสพร้อมเพย์
    expect(payload).toContain('01130066812345678'); // เบอร์มือถือในรูป 0066...
    expect(payload).toContain('5406199.37'); // tag 54 = ยอดเงิน
    expect(payload).toContain('5303764'); // สกุลเงินบาท
    expect(payload.slice(-4)).toBe(crc16(payload.slice(0, -4)));
  });

  it('วาดเป็น SVG ได้ และไม่มี PROMPTPAY_ID = ไม่สร้าง QR', () => {
    expect(renderQrSvg('test')).toMatch(/^<svg[\s\S]*<\/svg>\s*$/);
    delete (env as Record<string, unknown>).PROMPTPAY_ID;
    expect(promptPayQrDataUrl(19937)).toBeNull();
    (env as Record<string, unknown>).PROMPTPAY_ID = '081-234-5678';
    expect(promptPayQrDataUrl(19937)).toMatch(/^data:image\/svg\+xml;base64,/);
    (env as Record<string, unknown>).PROMPTPAY_ID = '12345';
    expect(promptPayQrDataUrl(19937)).toBeNull();
    delete (env as Record<string, unknown>).PROMPTPAY_ID;
  });

  it('แสดงยอดครบทุกสตางค์', () => {
    expect(formatSatangExact(19937)).toBe('฿199.37');
    expect(formatSatangExact(19901)).toBe('฿199.01');
    expect(formatSatangExact(129900)).toBe('฿1,299.00');
  });
});
