/**
 * ทดสอบการจัดการออร์เดอร์หลังบ้านกับ Supabase จริง (โค้ดจริงใน src/lib/admin/orders + RLS จริง)
 *
 * รัน:  npm run test:admin-orders
 * ต้องมีใน .env: PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 *
 * สร้างผู้ใช้ทดสอบชั่วคราว (อีเมล @example.com รหัสผ่านสุ่ม) 1 คนเป็นแอดมิน + ตั้ง TOTP ให้เป็น aal2
 * สร้างสินค้า draft + ออร์เดอร์ทดสอบ 2 รายการ (ยอด 1.01 / 1.02 บาท ไม่ชนออร์เดอร์จริง)
 * จบแล้วลบผู้ใช้ ออร์เดอร์ และสินค้าทดสอบทิ้งเสมอ
 * (แถวใน audit_log ที่เกิดจากการทดสอบลบไม่ได้ตามออกแบบ มี target_id เป็นเลขออร์เดอร์ทดสอบ)
 *
 * service_role ใช้แค่สร้าง/ลบข้อมูลทดสอบ ทุกการ "ลอง" ใช้ anon key + session ของแอดมินทดสอบ
 */
import { createHmac, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  countAwaitingReview,
  createAdminOrderRepository,
  getDeliveryItems,
  getOrderDetail,
  listOrders,
} from '../src/lib/admin/orders/repository.server';
import { transitionOrder } from '../src/lib/admin/orders/service';

const url = process.env.PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '') ?? '';
const anonKey = process.env.PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
const configured = Boolean(url && anonKey && serviceKey);

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const runId = randomBytes(3).toString('hex');
const fixtureSlug = `admin-orders-test-${runId}`;
const fixtureEmail = `admin-orders-test-${runId}@example.com`;

function totp(base32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v >= 0) bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

describe.skipIf(!configured)('หลังบ้านออร์เดอร์ กับ Supabase จริง', () => {
  const service = configured ? createClient(url, serviceKey, options) : (null as unknown as SupabaseClient);
  let admin: SupabaseClient;
  let aal1: SupabaseClient;
  let userId = '';
  const codes: string[] = [];
  const bankRef = `TEST-${runId.toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`;

  beforeAll(async () => {
    const product = await service
      .from('products')
      .insert({ slug: fixtureSlug, name: 'ทดสอบออร์เดอร์หลังบ้าน (ลบได้)', price_satang: 100, status: 'draft' })
      .select('id')
      .single();
    if (product.error) throw new Error(`สร้างสินค้าทดสอบไม่ได้: ${product.error.message}`);
    for (const amount of [101, 102]) {
      const order = await service
        .from('orders')
        .insert({
          access_token_hash: randomBytes(32).toString('hex'),
          product_id: product.data.id,
          product_name_snapshot: 'ทดสอบออร์เดอร์หลังบ้าน',
          amount_satang: amount,
          customer_name: 'ทดสอบ',
          customer_email: fixtureEmail,
          status: 'slip_uploaded',
          consent_privacy: true,
        })
        .select('code')
        .single();
      if (order.error) throw new Error(`สร้างออร์เดอร์ทดสอบไม่ได้: ${order.error.message}`);
      codes.push(order.data.code as string);
    }

    const email = `admin-orders-test-${runId}-${randomBytes(3).toString('hex')}@example.com`;
    const password = randomBytes(24).toString('base64url');
    const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(`createUser: ${created.error?.message}`);
    userId = created.data.user.id;
    const inserted = await service.from('admins').insert({ user_id: userId, email });
    if (inserted.error) throw new Error(`insert admins: ${inserted.error.message}`);

    aal1 = createClient(url, anonKey, options);
    await aal1.auth.signInWithPassword({ email, password });

    admin = createClient(url, anonKey, options);
    const signed = await admin.auth.signInWithPassword({ email, password });
    if (signed.error) throw new Error(`signIn: ${signed.error.message}`);
    const enrolled = await admin.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'test' });
    if (enrolled.error) throw new Error(`enroll: ${enrolled.error.message}`);
    const verified = await admin.auth.mfa.challengeAndVerify({
      factorId: enrolled.data.id,
      code: totp(enrolled.data.totp.secret),
    });
    if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  }, 60_000);

  afterAll(async () => {
    const o = await service.from('orders').delete().eq('customer_email', fixtureEmail);
    const p = await service.from('products').delete().eq('slug', fixtureSlug);
    if (o.error || p.error) console.error(`⚠️ ลบข้อมูลทดสอบไม่ครบ ค้นหา ${fixtureSlug} ใน Dashboard แล้วลบเอง`);
    if (userId) {
      const { error } = await service.auth.admin.deleteUser(userId);
      if (error) console.error(`⚠️ ลบผู้ใช้ทดสอบ ${userId} ไม่สำเร็จ ลบเองใน Supabase > Authentication > Users`);
    }
  }, 60_000);

  it('aal1 (ยังไม่ใส่รหัส 6 หลัก) เปลี่ยนสถานะไม่ได้ (RLS)', async () => {
    const { data, error } = await aal1
      .from('orders')
      .update({ status: 'rejected', reject_reason: 'x' })
      .eq('code', codes[0])
      .select('code');
    expect(error === null ? data : []).toEqual([]);
    const row = await service.from('orders').select('status').eq('code', codes[0]).single();
    expect(row.data?.status).toBe('slip_uploaded');
  });

  it('รายการ: เห็นออร์เดอร์ทดสอบ ค้นด้วยอีเมลได้ และนับรอตรวจได้', async () => {
    const { items, total } = await listOrders(admin, {
      status: 'all',
      search: { kind: 'email', pattern: `%${fixtureEmail.replace(/_/g, '\\_')}%` },
      page: 1,
    });
    expect(total).toBe(2);
    expect(items.map((i) => i.code).sort()).toEqual([...codes].sort());
    expect(await countAwaitingReview(admin)).toBeGreaterThanOrEqual(2);
  });

  it('deliver ก่อน verify ไม่ได้', async () => {
    const repo = createAdminOrderRepository(admin);
    expect(await transitionOrder(repo, codes[0], { action: 'deliver' })).toEqual({
      ok: false,
      kind: 'wrong_status',
      current: 'slip_uploaded',
    });
  });

  it('verify สำเร็จ และ audit_log ถูกบันทึกในชื่อแอดมิน', async () => {
    const repo = createAdminOrderRepository(admin);
    const result = await transitionOrder(repo, codes[0], { action: 'verify', bankRef });
    expect(result).toEqual({ ok: true, status: 'verified', auditFailed: false });
    const detail = await getOrderDetail(admin, codes[0]);
    expect(detail).toMatchObject({ status: 'verified', bankRef });
    expect(detail?.verifiedAt).not.toBeNull();
    const audit = await service
      .from('audit_log')
      .select('admin_id, action')
      .eq('target_table', 'orders')
      .eq('target_id', codes[0]);
    expect(audit.data).toEqual([{ admin_id: userId, action: 'admin.order.verify' }]);
  });

  it('กดยืนยันซ้ำ → wrong_status (WHERE status = เดิม ไม่ตรง) ไม่มีแถวถูกแก้', async () => {
    const repo = createAdminOrderRepository(admin);
    expect(await repo.updateStatus(codes[0], 'slip_uploaded', { status: 'rejected', rejectReason: 'x' })).toBe('stale');
    expect(await transitionOrder(repo, codes[0], { action: 'verify', bankRef })).toMatchObject({
      ok: false,
      kind: 'wrong_status',
      current: 'verified',
    });
  });

  it('bank_ref ซ้ำกับออร์เดอร์อื่น → ปฏิเสธ (ทั้งตอนเช็กก่อน และ unique index ของฐานข้อมูล)', async () => {
    const repo = createAdminOrderRepository(admin);
    expect(await transitionOrder(repo, codes[1], { action: 'verify', bankRef })).toEqual({
      ok: false,
      kind: 'duplicate_bank_ref',
      otherCode: codes[0],
    });
    // ข้ามการเช็กก่อน ยิง update ตรงๆ: unique index ต้องจับได้ (error 23505)
    expect(
      await repo.updateStatus(codes[1], 'slip_uploaded', {
        status: 'verified',
        bankRef,
        verifiedAt: new Date().toISOString(),
      }),
    ).toBe('duplicate_bank_ref');
    const row = await service.from('orders').select('status, bank_ref').eq('code', codes[1]).single();
    expect(row.data).toEqual({ status: 'slip_uploaded', bank_ref: null });
  });

  it('สินค้าที่ยังไม่มีลิงก์ทำสำเนา → url = null (หน้าเว็บเตือนและปิดปุ่มส่ง)', async () => {
    const detail = await getOrderDetail(admin, codes[0]);
    const items = await getDeliveryItems(admin, detail!.productId);
    expect(items).toEqual([{ name: 'ทดสอบออร์เดอร์หลังบ้าน (ลบได้)', url: null }]);
  });

  it('verified → delivered สำเร็จ แล้ว deliver ซ้ำไม่ได้', async () => {
    const repo = createAdminOrderRepository(admin);
    expect(await transitionOrder(repo, codes[0], { action: 'deliver' })).toMatchObject({ ok: true, status: 'delivered' });
    expect(await transitionOrder(repo, codes[0], { action: 'deliver' })).toMatchObject({
      ok: false,
      kind: 'wrong_status',
      current: 'delivered',
    });
  });

  it('reject ออร์เดอร์ที่รอตรวจ พร้อมเหตุผล', async () => {
    const repo = createAdminOrderRepository(admin);
    expect(await transitionOrder(repo, codes[1], { action: 'reject', reason: 'ไม่พบเงินเข้า (ทดสอบ)' })).toMatchObject({
      ok: true,
      status: 'rejected',
    });
    const detail = await getOrderDetail(admin, codes[1]);
    expect(detail).toMatchObject({ status: 'rejected', rejectReason: 'ไม่พบเงินเข้า (ทดสอบ)' });
  });
});
