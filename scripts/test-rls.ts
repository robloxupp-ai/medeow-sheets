/**
 * ทดสอบ RLS และสิทธิ์ไฟล์ของ Supabase จากมุมคนทั่วไป (anon key ตัวเดียวกับที่อยู่ในเบราว์เซอร์)
 *
 * รัน:  npm run test:rls
 * อ่านค่าจากไฟล์ .env:
 *   PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY   (จำเป็น)
 *   SUPABASE_SERVICE_ROLE_KEY                       (ไม่บังคับ แต่แนะนำ)
 *
 * ถ้ามี service_role key สคริปต์จะสร้าง "ข้อมูลทดสอบ" ชั่วคราว (สินค้า draft, ออร์เดอร์, ลิงก์ลับ,
 * คำขอใบเสนอราคา, ผู้ลงชื่อของฟรี, ไฟล์สลิป, ไฟล์แนบ) แล้วลองให้ anon อ่าน/แก้/ลบ
 * จากนั้นลบข้อมูลทดสอบทิ้งเมื่อจบ ถ้าไม่มีคีย์นี้ ข้อที่ต้องใช้ข้อมูลทดสอบจะถูก "ข้าม"
 *
 * การทดสอบทุกข้อ "ลองทำ" ด้วย anon key เท่านั้น service_role ใช้แค่เตรียม/ตรวจ/ลบข้อมูลทดสอบ
 * สคริปต์นี้รันบนเครื่องเท่านั้น ห้าม import ไฟล์นี้ในโค้ดเว็บ
 */
import { createClient } from '@supabase/supabase-js';
import { randomBytes, randomUUID } from 'node:crypto';

// ---------------------------------------------------------------------------
// ค่าตั้งต้น
// ---------------------------------------------------------------------------
const url = process.env.PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
const anonKey = process.env.PUBLIC_SUPABASE_ANON_KEY?.trim();
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || undefined;

if (!url || !anonKey) {
  console.error('❌ ไม่พบ PUBLIC_SUPABASE_URL หรือ PUBLIC_SUPABASE_ANON_KEY ในไฟล์ .env');
  console.error('   คัดลอกจาก Supabase Dashboard > Project Settings > API แล้วใส่ในไฟล์ .env');
  process.exit(1);
}

/** บอกว่าคีย์เป็นของ role ไหน (รองรับคีย์แบบ JWT เดิม และ sb_publishable_/sb_secret_ แบบใหม่) */
function keyRole(key: string): string | null {
  if (key.startsWith('sb_secret_')) return 'service_role';
  if (key.startsWith('sb_publishable_')) return 'anon';
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

if (keyRole(anonKey) === 'service_role') {
  console.error('❌ PUBLIC_SUPABASE_ANON_KEY เป็น service_role key (คีย์ลับ)!');
  console.error('   ห้ามใส่คีย์ลับในตัวแปรที่ขึ้นต้นด้วย PUBLIC_ ให้เปลี่ยนเป็น anon / publishable key');
  process.exit(1);
}
if (serviceKey && keyRole(serviceKey) === 'anon') {
  console.error('❌ SUPABASE_SERVICE_ROLE_KEY เป็น anon key ให้ใส่ service_role / secret key');
  process.exit(1);
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
/** คนทั่วไป: ใช้ทดสอบทุกข้อ */
const anon = createClient(url, anonKey, clientOptions);
/** ใช้เตรียม/ตรวจ/ลบข้อมูลทดสอบเท่านั้น */
const service = serviceKey ? createClient(url, serviceKey, clientOptions) : null;

// ---------------------------------------------------------------------------
// ตัวช่วยแสดงผล
// ---------------------------------------------------------------------------
type Verdict = { ok: boolean; detail: string } | { skip: string };

let no = 0;
let passed = 0;
let failed = 0;
let skipped = 0;

async function test(name: string, run: () => Promise<Verdict>): Promise<void> {
  no += 1;
  let verdict: Verdict;
  try {
    verdict = await run();
  } catch (err) {
    verdict = { ok: false, detail: `สคริปต์ผิดพลาด: ${err instanceof Error ? err.message : String(err)}` };
  }
  const label = `${String(no).padStart(2, ' ')}. ${name}`;
  if ('skip' in verdict) {
    skipped += 1;
    console.log(`⏭️  ข้าม      ${label}  (${verdict.skip})`);
  } else if (verdict.ok) {
    passed += 1;
    console.log(`✅ ผ่าน      ${label}  (${verdict.detail})`);
  } else {
    failed += 1;
    console.log(`❌ ไม่ผ่าน   ${label}  (${verdict.detail})`);
  }
}

function section(title: string): void {
  console.log(`\n— ${title} —`);
}

type DbError = { code?: string; message: string } | null;

function errText(error: NonNullable<DbError>): string {
  return error.code ? `ถูกปฏิเสธ: ${error.code}` : 'ถูกปฏิเสธ';
}

/** อ่านแล้วต้อง "ไม่เห็นอะไร": error หรือได้ 0 แถว */
function expectNoRows(res: { data: unknown[] | null; error: DbError }): Verdict {
  if (res.error) return { ok: true, detail: errText(res.error) };
  const n = res.data?.length ?? 0;
  return n === 0 ? { ok: true, detail: 'ไม่เห็นข้อมูล' } : { ok: false, detail: `เห็นข้อมูล ${n} แถว` };
}

/** เพิ่มแถวต้องไม่สำเร็จ */
function expectInsertDenied(res: { error: DbError }): Verdict {
  return res.error
    ? { ok: true, detail: errText(res.error) }
    : { ok: false, detail: 'เพิ่มข้อมูลสำเร็จ! RLS ไม่ได้กันไว้' };
}

/** แก้/ลบต้องไม่โดนแถวไหนเลย: error หรือได้ 0 แถวกลับมา */
function expectNoRowsChanged(res: { data: unknown[] | null; error: DbError }): Verdict {
  if (res.error) return { ok: true, detail: errText(res.error) };
  const n = res.data?.length ?? 0;
  return n === 0 ? { ok: true, detail: 'ไม่มีแถวถูกเปลี่ยน' } : { ok: false, detail: `เปลี่ยนได้ ${n} แถว!` };
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const hex64 = () => randomBytes(32).toString('hex');
// รูป PNG ขนาด 1x1 จุด ใช้เป็นไฟล์ทดสอบ
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const TINY_PDF = Buffer.from('%PDF-1.4\n%rls-test\n%%EOF\n', 'utf8');

// ---------------------------------------------------------------------------
// ข้อมูลทดสอบ (สร้างด้วย service_role ถ้ามี)
// ---------------------------------------------------------------------------
type Fixtures = {
  productId: string;
  productSlug: string;
  orderId: string;
  quoteId: string;
  signupId: string;
  slipPath: string;
  quoteFilePath: string;
};

const runId = randomUUID().slice(0, 8);

async function createFixtures(): Promise<Fixtures | null> {
  if (!service) return null;
  const slug = `rls-test-${runId}`;

  const product = await service
    .from('products')
    .insert({ slug, name: 'ทดสอบ RLS (ลบได้)', price_satang: 100, status: 'draft' })
    .select('id')
    .single();
  if (product.error) throw new Error(`สร้างสินค้าทดสอบไม่ได้: ${product.error.message}`);
  const productId = product.data.id as string;

  const secret = await service
    .from('product_secrets')
    .insert({ product_id: productId, copy_url: 'https://docs.google.com/spreadsheets/d/rls-test/copy' });
  if (secret.error) throw new Error(`สร้างลิงก์ลับทดสอบไม่ได้: ${secret.error.message}`);

  const order = await service
    .from('orders')
    .insert({
      access_token_hash: hex64(),
      product_id: productId,
      product_name_snapshot: 'ทดสอบ RLS',
      amount_satang: 100,
      customer_name: 'ทดสอบ RLS',
      customer_email: `rls-test-${runId}@example.com`,
      status: 'cancelled',
      consent_privacy: true,
    })
    .select('id')
    .single();
  if (order.error) throw new Error(`สร้างออร์เดอร์ทดสอบไม่ได้: ${order.error.message}`);

  const quote = await service
    .from('quote_requests')
    .insert({
      name: 'ทดสอบ RLS',
      email: `rls-test-${runId}@example.com`,
      task: 'ข้อมูลทดสอบ RLS ลบได้',
      tool: 'other',
      consent_privacy: true,
    })
    .select('id')
    .single();
  if (quote.error) throw new Error(`สร้างคำขอใบเสนอราคาทดสอบไม่ได้: ${quote.error.message}`);

  const signup = await service
    .from('free_signups')
    .insert({ name: 'ทดสอบ RLS', email: `rls-test-${runId}@example.com` })
    .select('id')
    .single();
  if (signup.error) throw new Error(`สร้างผู้ลงชื่อทดสอบไม่ได้: ${signup.error.message}`);

  const slipPath = `rls-test/${runId}.png`;
  const slip = await service.storage
    .from('slips')
    .upload(slipPath, TINY_PNG, { contentType: 'image/png', upsert: true });
  if (slip.error) throw new Error(`อัปโหลดสลิปทดสอบไม่ได้: ${slip.error.message}`);

  const quoteFilePath = `rls-test/${runId}.pdf`;
  const qf = await service.storage
    .from('quote-files')
    .upload(quoteFilePath, TINY_PDF, { contentType: 'application/pdf', upsert: true });
  if (qf.error) throw new Error(`อัปโหลดไฟล์แนบทดสอบไม่ได้: ${qf.error.message}`);

  return {
    productId,
    productSlug: slug,
    orderId: order.data.id as string,
    quoteId: quote.data.id as string,
    signupId: signup.data.id as string,
    slipPath,
    quoteFilePath,
  };
}

/** ลบข้อมูลทดสอบทั้งหมดของรอบนี้ (เรียกเสมอ แม้ทดสอบพัง) */
async function cleanupFixtures(): Promise<void> {
  if (!service) return;
  const email = `rls-test-${runId}@example.com`;
  const problems: string[] = [];
  const note = (what: string, error: DbError) => {
    if (error) problems.push(`${what}: ${error.message}`);
  };
  note('ไฟล์สลิป', (await service.storage.from('slips').remove([`rls-test/${runId}.png`])).error);
  note('ไฟล์แนบ', (await service.storage.from('quote-files').remove([`rls-test/${runId}.pdf`])).error);
  note('ออร์เดอร์', (await service.from('orders').delete().eq('customer_email', email)).error);
  note('คำขอใบเสนอราคา', (await service.from('quote_requests').delete().eq('email', email)).error);
  note('ผู้ลงชื่อ', (await service.from('free_signups').delete().eq('email', email)).error);
  // ลบสินค้าแล้ว product_secrets ถูกลบตาม (on delete cascade)
  note('สินค้า', (await service.from('products').delete().eq('slug', `rls-test-${runId}`)).error);
  if (problems.length > 0) {
    console.log('\n⚠️  ลบข้อมูลทดสอบไม่ครบ ลบเองใน Dashboard (ค้นหาคำว่า rls-test):');
    for (const p of problems) console.log(`   - ${p}`);
  }
}

// ---------------------------------------------------------------------------
// ชุดทดสอบ
// ---------------------------------------------------------------------------
async function runTests(fx: Fixtures | null): Promise<void> {
  const needFixture = 'ต้องมี SUPABASE_SERVICE_ROLE_KEY ใน .env เพื่อสร้างข้อมูลทดสอบ';

  // ----- products -----
  section('สินค้า (products)');

  await test('อ่านสินค้าที่ไม่ใช่ draft ได้', async () => {
    const { data, error } = await anon.from('products').select('slug, status');
    if (error) return { ok: false, detail: `อ่านไม่ได้: ${error.code ?? error.message}` };
    if (!data || data.length === 0) {
      return { ok: false, detail: 'ได้ 0 แถว (รัน seed แล้วหรือยัง?)' };
    }
    const drafts = data.filter((p) => p.status === 'draft');
    return drafts.length === 0
      ? { ok: true, detail: `เห็น ${data.length} ชิ้น ไม่มี draft ปน` }
      : { ok: false, detail: `เห็น draft ${drafts.length} ชิ้น` };
  });

  await test('อ่านสินค้า draft ไม่ได้', async () => {
    const byStatus = await anon.from('products').select('id').eq('status', 'draft');
    const v = expectNoRows(byStatus);
    if (!('ok' in v) || !v.ok) return v;
    if (!fx) return { ok: true, detail: 'ไม่เห็น draft (ไม่มีสินค้า draft ทดสอบ เพราะไม่มี service_role key)' };
    return expectNoRows(await anon.from('products').select('id').eq('slug', fx.productSlug));
  });

  await test('เพิ่มสินค้าไม่ได้', async () =>
    expectInsertDenied(
      await anon.from('products').insert({ slug: `rls-hack-${runId}`, name: 'hack', price_satang: 100 }),
    ));

  await test('แก้ราคาสินค้าไม่ได้', async () =>
    expectNoRowsChanged(await anon.from('products').update({ price_satang: 1 }).neq('id', NIL_UUID).select('id')));

  await test('ลบสินค้าไม่ได้', async () =>
    expectNoRowsChanged(await anon.from('products').delete().neq('id', NIL_UUID).select('id')));

  // ----- ตารางที่แอดมินเท่านั้นเข้าถึงได้ -----
  const adminOnly: Array<{
    table: string;
    label: string;
    insert: Record<string, unknown>;
    update: Record<string, unknown>;
  }> = [
    {
      table: 'orders',
      label: 'ออร์เดอร์ (orders)',
      insert: {
        access_token_hash: hex64(),
        product_id: fx?.productId ?? NIL_UUID,
        product_name_snapshot: 'hack',
        amount_satang: 101,
        customer_name: 'hack',
        customer_email: 'hack@example.com',
        consent_privacy: true,
      },
      update: { status: 'delivered', delivered_at: new Date().toISOString(), verified_at: new Date().toISOString() },
    },
    {
      table: 'product_secrets',
      label: 'ลิงก์ทำสำเนา (product_secrets)',
      insert: { product_id: fx?.productId ?? NIL_UUID, copy_url: 'https://docs.google.com/hack' },
      update: { copy_url: 'https://docs.google.com/hack' }, // ใช้ neq ด้านล่างครอบทุกแถวอยู่แล้ว
    },
    {
      table: 'admins',
      label: 'แอดมิน (admins)',
      insert: { user_id: randomUUID(), email: 'hack@example.com' },
      update: { email: 'hack@example.com' },
    },
    {
      table: 'quote_requests',
      label: 'คำขอใบเสนอราคา (quote_requests)',
      insert: { name: 'hack', email: 'hack@example.com', task: 'hack', tool: 'other', consent_privacy: true },
      update: { admin_note: 'hack' },
    },
    {
      table: 'free_signups',
      label: 'ผู้ลงชื่อของฟรี (free_signups)',
      insert: { name: 'hack', email: `hack-${runId}@example.com` },
      update: { name: 'hack' },
    },
    {
      table: 'audit_log',
      label: 'บันทึกแอดมิน (audit_log)',
      insert: { admin_id: randomUUID(), action: 'hack' },
      update: { action: 'hack' },
    },
  ];

  for (const t of adminOnly) {
    section(t.label);
    await test(`อ่าน ${t.table} ไม่ได้`, async () => expectNoRows(await anon.from(t.table).select('*').limit(5)));
    await test(`เพิ่ม ${t.table} ไม่ได้`, async () => expectInsertDenied(await anon.from(t.table).insert(t.insert)));
    // แก้/ลบ "ทุกแถว" (id <> NIL) เพื่อให้ครอบแถวทดสอบด้วย
    await test(`แก้ ${t.table} ไม่ได้`, async () =>
      expectNoRowsChanged(await anon.from(t.table).update(t.update).neq('id', NIL_UUID).select('id')));
    await test(`ลบ ${t.table} ไม่ได้`, async () =>
      expectNoRowsChanged(await anon.from(t.table).delete().neq('id', NIL_UUID).select('id')));
  }

  // ----- settings -----
  section('ค่าตั้งค่าร้าน (settings)');
  const privateKeys = [
    'order_expiry_hours',
    'slip_retention_days',
    'quote_file_retention_days',
    'free_template_url',
  ];

  await test('อ่านค่า settings ที่เป็น public ได้ (shop_open)', async () => {
    const { data, error } = await anon.from('settings').select('key, value').eq('key', 'shop_open');
    if (error) return { ok: false, detail: `อ่านไม่ได้: ${error.code ?? error.message}` };
    return data && data.length === 1
      ? { ok: true, detail: `shop_open = ${JSON.stringify(data[0].value)}` }
      : { ok: false, detail: 'ไม่พบ shop_open (รัน migration แล้วหรือยัง?)' };
  });

  await test('อ่านค่า settings ที่ไม่ public ไม่ได้', async () => {
    const named = expectNoRows(await anon.from('settings').select('key').in('key', privateKeys));
    if (!('ok' in named) || !named.ok) return named;
    const all = await anon.from('settings').select('key, is_public');
    if (all.error) return { ok: true, detail: errText(all.error) };
    const leaked = (all.data ?? []).filter((r) => r.is_public !== true).map((r) => r.key);
    return leaked.length === 0
      ? { ok: true, detail: `เห็นเฉพาะค่า public ${all.data?.length ?? 0} ค่า` }
      : { ok: false, detail: `เห็นค่าลับ: ${leaked.join(', ')}` };
  });

  await test('แก้ settings ไม่ได้', async () =>
    expectNoRowsChanged(await anon.from('settings').update({ value: false }).eq('key', 'shop_open').select('key')));

  await test('เพิ่ม settings ไม่ได้', async () =>
    expectInsertDenied(await anon.from('settings').insert({ key: `rls_hack_${runId.replace(/-/g, '')}`, value: true, is_public: true })));

  await test('ลบ settings ไม่ได้', async () =>
    expectNoRowsChanged(await anon.from('settings').delete().neq('key', '').select('key')));

  // ----- is_admin -----
  section('ฟังก์ชัน is_admin()');
  await test('คนทั่วไปไม่ใช่แอดมิน (is_admin = false)', async () => {
    const { data, error } = await anon.rpc('is_admin');
    if (error) return { ok: false, detail: `เรียกไม่ได้: ${error.code ?? error.message}` };
    return data === false ? { ok: true, detail: 'ได้ false' } : { ok: false, detail: `ได้ ${JSON.stringify(data)}` };
  });

  // ----- storage -----
  for (const bucket of ['slips', 'quote-files'] as const) {
    section(`ไฟล์ใน bucket ส่วนตัว: ${bucket}`);
    const path = bucket === 'slips' ? fx?.slipPath : fx?.quoteFilePath;

    await test(`ดูรายชื่อไฟล์ใน ${bucket} ไม่ได้`, async () => {
      const root = await anon.storage.from(bucket).list();
      const folder = await anon.storage.from(bucket).list('rls-test');
      if (root.error && folder.error) return { ok: true, detail: errText(root.error) };
      const n = (root.data?.length ?? 0) + (folder.data?.length ?? 0);
      return n === 0 ? { ok: true, detail: 'ไม่เห็นไฟล์' } : { ok: false, detail: `เห็น ${n} ไฟล์` };
    });

    await test(`ดาวน์โหลดไฟล์ใน ${bucket} ไม่ได้`, async () => {
      if (!path) return { skip: needFixture };
      const { data, error } = await anon.storage.from(bucket).download(path);
      return error || !data
        ? { ok: true, detail: 'ถูกปฏิเสธ' }
        : { ok: false, detail: `ดาวน์โหลดได้ ${data.size} ไบต์!` };
    });

    await test(`ขอ signed URL ของไฟล์ใน ${bucket} ไม่ได้`, async () => {
      if (!path) return { skip: needFixture };
      const { data, error } = await anon.storage.from(bucket).createSignedUrl(path, 60);
      return error || !data?.signedUrl
        ? { ok: true, detail: 'ถูกปฏิเสธ' }
        : { ok: false, detail: 'ออก signed URL ได้!' };
    });

    await test(`เปิดไฟล์ใน ${bucket} ผ่านลิงก์สาธารณะไม่ได้`, async () => {
      if (!path) return { skip: needFixture };
      const res = await fetch(`${url}/storage/v1/object/public/${bucket}/${path}`);
      await res.body?.cancel();
      return res.ok
        ? { ok: false, detail: `เปิดได้ (HTTP ${res.status}) bucket นี้เป็นสาธารณะ!` }
        : { ok: true, detail: `HTTP ${res.status}` };
    });

    await test(`อัปโหลดไฟล์เข้า ${bucket} เองไม่ได้ (ต้องใช้ signed upload URL)`, async () => {
      const { error } = await anon.storage
        .from(bucket)
        .upload(`rls-hack/${runId}.png`, TINY_PNG, { contentType: 'image/png' });
      return error ? { ok: true, detail: 'ถูกปฏิเสธ' } : { ok: false, detail: 'อัปโหลดได้!' };
    });
  }

  section('ไฟล์ใน bucket สาธารณะ: product-images');
  await test('อัปโหลดรูปสินค้าเองไม่ได้', async () => {
    const { error } = await anon.storage
      .from('product-images')
      .upload(`rls-hack/${runId}.png`, TINY_PNG, { contentType: 'image/png' });
    return error ? { ok: true, detail: 'ถูกปฏิเสธ' } : { ok: false, detail: 'อัปโหลดได้!' };
  });

  // ----- ข้อมูลทดสอบยังอยู่ครบ -----
  section('ตรวจซ้ำด้วย service_role');
  await test('ข้อมูลทดสอบไม่ถูกแก้หรือลบโดย anon', async () => {
    if (!fx || !service) return { skip: needFixture };
    const order = await service.from('orders').select('status, admin_note').eq('id', fx.orderId).single();
    const secret = await service.from('product_secrets').select('copy_url').eq('product_id', fx.productId).single();
    const shop = await service.from('settings').select('value').eq('key', 'shop_open').single();
    const problems: string[] = [];
    if (order.error || order.data.status !== 'cancelled' || order.data.admin_note !== null) problems.push('ออร์เดอร์');
    if (secret.error || !secret.data.copy_url.endsWith('/rls-test/copy')) problems.push('ลิงก์ทำสำเนา');
    if (shop.error) problems.push('settings');
    return problems.length === 0
      ? { ok: true, detail: 'ทุกอย่างเหมือนเดิม' }
      : { ok: false, detail: `ถูกเปลี่ยน/หาย: ${problems.join(', ')}` };
  });

  // กันพลาด: ถ้า anon เพิ่มข้อมูลได้จริง ให้ลบทิ้ง
  if (service) {
    await service.from('products').delete().eq('slug', `rls-hack-${runId}`);
    await service.from('free_signups').delete().eq('email', `hack-${runId}@example.com`);
    await service.storage.from('slips').remove([`rls-hack/${runId}.png`]);
    await service.storage.from('quote-files').remove([`rls-hack/${runId}.png`]);
    await service.storage.from('product-images').remove([`rls-hack/${runId}.png`]);
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
console.log('ทดสอบสิทธิ์ของคนทั่วไป (anon key) กับ Supabase');
console.log(`โปรเจกต์: ${new URL(url).host}`);
console.log(
  service
    ? 'มี service_role key: จะสร้างข้อมูลทดสอบชั่วคราว แล้วลบทิ้งเมื่อจบ'
    : 'ไม่มี service_role key: ข้อที่ต้องใช้ข้อมูลทดสอบจะถูกข้าม',
);

let fixtures: Fixtures | null = null;
try {
  fixtures = await createFixtures();
  await runTests(fixtures);
} catch (err) {
  failed += 1;
  console.log(`\n❌ ทดสอบไม่จบ: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await cleanupFixtures();
}

console.log(`\nสรุป: ผ่าน ${passed} ข้อ, ไม่ผ่าน ${failed} ข้อ, ข้าม ${skipped} ข้อ`);
if (failed > 0) {
  console.log('❌ มีข้อที่ไม่ผ่าน ห้ามเปิดเว็บจริงจนกว่าจะแก้');
  process.exit(1);
}
console.log('✅ ผ่านทั้งหมด');
