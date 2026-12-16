/**
 * ทดสอบหลังบ้านส่วนสินค้าและตั้งค่าร้าน กับ Supabase จริง (โค้ดจริงใน src/lib/admin/products|settings + RLS จริง)
 *
 * รัน:  npm run test:admin-products
 * ต้องมีใน .env: PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 *
 * สร้างผู้ใช้ทดสอบชั่วคราว (อีเมล @example.com รหัสผ่านสุ่ม) เป็นแอดมิน + TOTP (aal2)
 * สร้างสินค้า draft ทดสอบ 3 ชิ้น (ต่อท้ายลำดับ) + ออร์เดอร์ทดสอบ 1 รายการ (สถานะยกเลิก) + รูปทดสอบ 1 ไฟล์
 * ค่าตั้งค่าที่แตะ: quote_file_retention_days (ไม่มีหน้าไหนใช้) เปลี่ยนแล้วคืนค่าเดิมทันที
 * จบแล้วลบผู้ใช้ ออร์เดอร์ สินค้า และรูปทดสอบทิ้งเสมอ
 * (แถวใน audit_log ที่เกิดจากการทดสอบลบไม่ได้ตามออกแบบ)
 *
 * service_role ใช้แค่สร้าง/ลบข้อมูลทดสอบและอ่านผลมาเทียบ ทุกการ "ลอง" ใช้ anon key + session ของแอดมินทดสอบ
 */
import { createHmac, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  createAdminProductRepository,
  PRODUCT_IMAGE_BUCKET,
  uploadProductImage,
} from '../src/lib/admin/products/repository.server';
import { createProductFormSchema, isAllowedImageUrl, productImageBase } from '../src/lib/admin/products/schemas';
import { moveProduct, saveProduct, saveProductSecret } from '../src/lib/admin/products/service';
import { getDeliveryItems } from '../src/lib/admin/orders/repository.server';
import { deliveryEmail } from '../src/lib/admin/orders/email-templates';
import { createSettingsRepository } from '../src/lib/admin/settings/repository.server';
import { saveSettings, toShopSettings } from '../src/lib/admin/settings/service';
import { settingsFormSchema } from '../src/lib/admin/settings/schemas';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

const url = process.env.PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '') ?? '';
const anonKey = process.env.PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
const configured = Boolean(url && anonKey && serviceKey);

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const runId = randomBytes(3).toString('hex');
const prefix = `admin-products-test-${runId}`;
const fixtureEmail = `${prefix}@example.com`;
const secretUrl = `https://docs.google.com/spreadsheets/d/TEST${runId}SECRETxxxxxxxx/copy`;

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

const imageBase = productImageBase(url);
const schema = createProductFormSchema(imageBase);
const formFor = (extra: Record<string, unknown>) =>
  schema.parse({ price: '199', type: 'single', status: 'draft', confirm: 'yes', ...extra });

describe.skipIf(!configured)('หลังบ้านสินค้า/ตั้งค่า กับ Supabase จริง', () => {
  const service = configured ? createClient(url, serviceKey, options) : (null as unknown as SupabaseClient);
  let admin: SupabaseClient;
  let aal1: SupabaseClient;
  let userId = '';
  const ids: Record<string, string> = {};
  const uploadedPaths: string[] = [];

  beforeAll(async () => {
    const email = `${prefix}-${randomBytes(3).toString('hex')}@example.com`;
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
    if (uploadedPaths.length) {
      const f = await service.storage.from(PRODUCT_IMAGE_BUCKET).remove(uploadedPaths);
      if (f.error) console.error(`⚠️ ลบรูปทดสอบไม่ได้ ลบ ${uploadedPaths.join(', ')} ใน Storage > product-images เอง`);
    }
    const o = await service.from('orders').delete().eq('customer_email', fixtureEmail);
    const p = await service.from('products').delete().like('slug', `${prefix}%`);
    if (o.error || p.error) console.error(`⚠️ ลบข้อมูลทดสอบไม่ครบ ค้นหา ${prefix} ใน Dashboard แล้วลบเอง`);
    if (userId) {
      const { error } = await service.auth.admin.deleteUser(userId);
      if (error) console.error(`⚠️ ลบผู้ใช้ทดสอบ ${userId} ไม่สำเร็จ ลบเองใน Supabase > Authentication > Users`);
    }
  }, 60_000);

  it('สร้างสินค้า 2 ชิ้น + ชุดรวม ด้วย session แอดมิน (ต่อท้ายลำดับ, audit ครบ)', async () => {
    const repo = createAdminProductRepository(admin);
    for (const key of ['a', 'b']) {
      const result = await saveProduct(
        repo,
        formFor({ slug: `${prefix}-${key}`, name: `ทดสอบสินค้า ${key} (ลบได้)`, 'features.0': 'จุดเด่น', 'faq.0.q': 'ถาม', 'faq.0.a': 'ตอบ' }),
        null,
      );
      expect(result).toMatchObject({ ok: true, changed: true, auditFailed: false });
      if (result.ok) ids[key] = result.id;
    }
    const bundle = await saveProduct(
      repo,
      formFor({ slug: `${prefix}-set`, name: 'ทดสอบชุดรวม (ลบได้)', type: 'bundle', price: '299', bundle_items: [`${prefix}-a`, `${prefix}-b`] }),
      null,
    );
    expect(bundle).toMatchObject({ ok: true });
    if (bundle.ok) ids.set = bundle.id;

    const rows = await service.from('products').select('slug, sort_order, features, faq').like('slug', `${prefix}%`);
    expect(rows.data).toHaveLength(3);
    const audits = await service.from('audit_log').select('action').eq('target_id', ids.a);
    expect(audits.data?.map((r) => r.action)).toContain('admin.product.create');
  });

  it('aal1 (ยังไม่ใส่รหัส 6 หลัก) แก้สินค้า/อ่านลิงก์ลับ/อัปโหลดรูปไม่ได้ (RLS)', async () => {
    const upd = await aal1.from('products').update({ price_satang: 1 }).eq('id', ids.a).select('id');
    expect(upd.error === null ? upd.data : []).toEqual([]);
    const sec = await aal1.from('product_secrets').select('copy_url');
    expect(sec.error === null ? sec.data : []).toEqual([]);
    const up = await aal1.storage.from(PRODUCT_IMAGE_BUCKET).upload(`products/${prefix}-x.png`, PNG_1PX, { contentType: 'image/png' });
    expect(up.error).not.toBeNull();
  });

  it('แก้ราคา/ชื่อสินค้า ไม่กระทบออร์เดอร์เก่า (amount_satang + product_name_snapshot)', async () => {
    const order = await service
      .from('orders')
      .insert({
        access_token_hash: randomBytes(32).toString('hex'),
        product_id: ids.a,
        product_name_snapshot: 'ทดสอบสินค้า a (ลบได้)',
        amount_satang: 19900,
        customer_name: 'ทดสอบ',
        customer_email: fixtureEmail,
        status: 'cancelled',
        consent_privacy: true,
      })
      .select('code')
      .single();
    expect(order.error).toBeNull();

    const repo = createAdminProductRepository(admin);
    const current = await repo.getProduct(ids.a);
    const result = await saveProduct(
      repo,
      formFor({ slug: `${prefix}-a`, name: 'ชื่อใหม่ (ลบได้)', price: '249', updated_at: current!.updated_at, 'features.0': 'จุดเด่น', 'faq.0.q': 'ถาม', 'faq.0.a': 'ตอบ' }),
      { id: ids.a },
    );
    expect(result).toMatchObject({ ok: true, changed: true });

    const product = await service.from('products').select('name, price_satang').eq('id', ids.a).single();
    expect(product.data).toEqual({ name: 'ชื่อใหม่ (ลบได้)', price_satang: 24900 });
    const after = await service.from('orders').select('amount_satang, product_name_snapshot').eq('code', order.data!.code).single();
    expect(after.data).toEqual({ amount_satang: 19900, product_name_snapshot: 'ทดสอบสินค้า a (ลบได้)' });

    const audit = await service
      .from('audit_log')
      .select('detail')
      .eq('target_id', ids.a)
      .eq('action', 'admin.product.update')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();
    expect(audit.data?.detail).toMatchObject({
      changes: { price_satang: { old: 19900, new: 24900 }, name: { new: 'ชื่อใหม่ (ลบได้)' } },
    });
  });

  it('updated_at เก่า (เปิดฟอร์มค้างไว้ อีกเครื่องบันทึกไปแล้ว) = ไม่บันทึกทับ', async () => {
    const repo = createAdminProductRepository(admin);
    const result = await saveProduct(
      repo,
      formFor({ slug: `${prefix}-a`, name: 'ทับ', updated_at: '2020-01-01T00:00:00+00:00' }),
      { id: ids.a },
    );
    expect(result).toEqual({ ok: false, kind: 'stale' });
  });

  it('รายละเอียดยาว 5,000 ตัว: audit ย่อแล้วยังบันทึกได้ (ไม่ชน CHECK 10,000 ไบต์)', async () => {
    const repo = createAdminProductRepository(admin);
    const current = await repo.getProduct(ids.b);
    const result = await saveProduct(
      repo,
      formFor({ slug: `${prefix}-b`, name: current!.name, description: 'ก'.repeat(5000), updated_at: current!.updated_at, 'features.0': 'จุดเด่น', 'faq.0.q': 'ถาม', 'faq.0.a': 'ตอบ' }),
      { id: ids.b },
    );
    expect(result).toMatchObject({ ok: true, changed: true, auditFailed: false });
  });

  it('เปลี่ยน slug ของสินค้าที่อยู่ในชุดรวมไม่ได้ (ค้นชุดรวมจาก jsonb ได้จริง)', async () => {
    const repo = createAdminProductRepository(admin);
    const bundles = await repo.findBundlesContaining(`${prefix}-b`);
    expect(bundles.map((b) => b.id)).toEqual([ids.set]);
    const current = await repo.getProduct(ids.b);
    const result = await saveProduct(repo, formFor({ slug: `${prefix}-b2`, name: current!.name, updated_at: current!.updated_at }), {
      id: ids.b,
    });
    expect(result).toMatchObject({ ok: false, kind: 'used_in_bundle', reason: 'slug' });
  });

  it('slug ซ้ำกับสินค้าอื่น = duplicate_slug (unique ของฐานข้อมูล)', async () => {
    const repo = createAdminProductRepository(admin);
    const result = await saveProduct(repo, formFor({ slug: `${prefix}-a`, name: 'ซ้ำ' }), null);
    expect(result).toEqual({ ok: false, kind: 'duplicate_slug' });
  });

  it('เลื่อนลำดับ: สลับเฉพาะ 2 ชิ้น สินค้าจริงอื่นไม่ถูกแตะ', async () => {
    const before = await service.from('products').select('id, sort_order').not('slug', 'like', `${prefix}%`);
    const repo = createAdminProductRepository(admin);
    const list = await repo.listProducts();
    const order = list.filter((p) => p.slug.startsWith(prefix)).map((p) => p.id);
    expect(order).toEqual([ids.a, ids.b, ids.set]);

    expect(await moveProduct(repo, ids.b, 'up')).toMatchObject({ ok: true, moved: true, auditFailed: false });
    const after = (await repo.listProducts()).filter((p) => p.slug.startsWith(prefix)).map((p) => p.id);
    expect(after).toEqual([ids.b, ids.a, ids.set]);

    const others = await service.from('products').select('id, sort_order').not('slug', 'like', `${prefix}%`);
    expect(others.data).toEqual(before.data);
  });

  it('ลิงก์ทำสำเนา: บันทึกลง product_secrets อ่านได้เฉพาะแอดมิน audit ไม่มีตัวลิงก์', async () => {
    const repo = createAdminProductRepository(admin);
    expect(await saveProductSecret(repo, ids.a, secretUrl)).toMatchObject({ ok: true, changed: true, auditFailed: false });
    expect(await repo.getSecret(ids.a)).toBe(secretUrl);
    const anon = createClient(url, anonKey, options);
    const leaked = await anon.from('product_secrets').select('copy_url');
    expect(leaked.error === null ? leaked.data : []).toEqual([]);
    const audits = await service.from('audit_log').select('action, detail').eq('target_id', ids.a);
    expect(audits.data?.map((r) => r.action)).toContain('admin.product.secret');
    expect(JSON.stringify(audits.data)).not.toContain(`TEST${runId}`);
  });

  it('ชุดรวม: ขั้นส่งไฟล์ดึงลิงก์ทำสำเนาของทุกชิ้นใน bundle_items (ขาดชิ้นไหนบอกชิ้นนั้น)', async () => {
    // ตอนนี้มีลิงก์แค่ชิ้น a (จากเทสต์ก่อนหน้า) ชิ้น b ยังไม่มี
    const partial = await getDeliveryItems(admin, ids.set);
    expect(partial.map((i) => i.productId)).toEqual([ids.a, ids.b]);
    expect(partial.map((i) => i.url)).toEqual([secretUrl, null]);

    const urlB = `https://docs.google.com/spreadsheets/d/TEST${runId}SECRETbbbbbbbb/copy`;
    await saveProductSecret(createAdminProductRepository(admin), ids.b, urlB);
    const full = await getDeliveryItems(admin, ids.set);
    expect(full.map((i) => i.url)).toEqual([secretUrl, urlB]);

    const draft = deliveryEmail(
      { customerName: 'ทดสอบ', customerEmail: fixtureEmail, productName: 'ทดสอบชุดรวม', code: 'MS-TEST2' },
      full.map((i) => ({ name: i.name, url: i.url! })),
      'https://example.com/how-to-get',
    );
    expect(draft.body).toContain(secretUrl);
    expect(draft.body).toContain(urlB);
  });

  it('ชุดรวมจริง bundle-office-3: ขั้นส่งไฟล์เห็นสินค้าครบ 3 ชิ้น (อ่านอย่างเดียว)', async () => {
    const real = await service.from('products').select('id, bundle_items').eq('slug', 'bundle-office-3').maybeSingle();
    if (!real.data) return; // ยังไม่มีชุดนี้ในฐานข้อมูล
    const items = await getDeliveryItems(admin, real.data.id as string);
    expect(items).toHaveLength((real.data.bundle_items as string[]).length);
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.productId !== null)).toBe(true);
    console.info('bundle-office-3: มีลิงก์ทำสำเนาแล้ว', items.filter((i) => i.url).length, 'จาก', items.length, 'ชิ้น');
  });

  it('อัปโหลดรูป: เข้า bucket product-images ด้วย session แอดมิน เปิดได้จากที่อยู่ public และผ่านตัวตรวจที่อยู่รูป', async () => {
    const { path, publicUrl } = await uploadProductImage(admin, new Blob([PNG_1PX], { type: 'image/png' }), 'image/png');
    uploadedPaths.push(path);
    expect(path).toMatch(/^products\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/);
    expect(isAllowedImageUrl(publicUrl, imageBase)).toBe(true);
    const res = await fetch(publicUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
  });

  it('ตั้งค่า: บันทึกเฉพาะค่าที่เปลี่ยน + audit ค่าเก่า → ใหม่ แล้วคืนค่าเดิม', async () => {
    const repo = createSettingsRepository(admin);
    const original = toShopSettings(await repo.getAll());
    const toForm = (s: typeof original) =>
      settingsFormSchema.parse({
        shop_open: s.shop_open ? 'on' : undefined,
        announcement: s.announcement,
        delivery_promise: s.delivery_promise,
        order_expiry_hours: String(s.order_expiry_hours),
        slip_retention_days: String(s.slip_retention_days),
        quote_file_retention_days: String(s.quote_file_retention_days),
        free_template_url: s.free_template_url,
        confirm: 'yes',
      });
    const bumped = original.quote_file_retention_days >= 3650 ? 3649 : original.quote_file_retention_days + 1;
    try {
      const result = await saveSettings(repo, toForm({ ...original, quote_file_retention_days: bumped }));
      expect(result).toMatchObject({ changedKeys: ['quote_file_retention_days'], auditFailed: false });
      const row = await service.from('settings').select('value').eq('key', 'quote_file_retention_days').single();
      expect(row.data?.value).toBe(bumped);
      const audit = await service
        .from('audit_log')
        .select('detail')
        .eq('action', 'admin.settings.update')
        .eq('admin_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      expect(audit.data?.detail).toEqual({
        changes: { quote_file_retention_days: { old: original.quote_file_retention_days, new: bumped } },
      });
    } finally {
      await saveSettings(repo, toForm(original));
    }
    const restored = await service.from('settings').select('value').eq('key', 'quote_file_retention_days').single();
    expect(restored.data?.value).toBe(original.quote_file_retention_days);
  });
});
