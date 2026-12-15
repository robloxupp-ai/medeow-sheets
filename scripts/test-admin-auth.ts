/**
 * ทดสอบด่านหลังบ้านกับ Supabase จริง (RLS + is_admin() + TOTP)
 *
 * รัน:  npm run test:admin
 * ต้องมีใน .env: PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 *
 * สคริปต์สร้าง "ผู้ใช้ทดสอบชั่วคราว" 2 คนใน Supabase Auth (อีเมล @example.com รหัสผ่านสุ่ม)
 *   - คนที่ 1 อยู่ในตาราง admins, คนที่ 2 ไม่อยู่
 * แล้วลองอ่านข้อมูลในแต่ละขั้น: ไม่ล็อกอิน / ผ่านรหัสผ่าน (aal1) / ผ่านรหัส 6 หลัก (aal2)
 * รหัส 6 หลักคำนวณในสคริปต์จาก secret ของ factor ทดสอบ (แบบเดียวกับแอปในมือถือ)
 * และสร้างสินค้า draft + ออร์เดอร์ทดสอบ 1 รายการ (ยกเลิกแล้ว) ไว้ลองอ่าน
 * จบแล้วลบผู้ใช้และข้อมูลทดสอบทิ้งเสมอ (ลบผู้ใช้ = ลบแถวใน admins และ factor ไปด้วย)
 *
 * service_role ใช้แค่สร้าง/ลบผู้ใช้ทดสอบ และนับข้อมูลจริงไว้เทียบ ทุกการ "ลอง" ใช้ anon key + session ของผู้ใช้ทดสอบ
 * สคริปต์นี้รันบนเครื่องเท่านั้น ห้าม import ในโค้ดเว็บ
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHmac, randomBytes } from 'node:crypto';

const url = process.env.PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
const anonKey = process.env.PUBLIC_SUPABASE_ANON_KEY?.trim();
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

if (!url || !anonKey || !serviceKey) {
  console.error('❌ ต้องมี PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY และ SUPABASE_SERVICE_ROLE_KEY ในไฟล์ .env');
  process.exit(1);
}

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const service = createClient(url, serviceKey, options);
const newClient = () => createClient(url, anonKey, options);

/* ------------------------------------------------------------------------- */

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? `  (${detail})` : ''}`);
}

/** รหัส 6 หลักแบบ TOTP (RFC 6238: HMAC-SHA1, 30 วินาที) จาก secret แบบ base32 */
function totp(base32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) continue;
    bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

interface TempUser {
  id: string;
  email: string;
  password: string;
}

const created: string[] = [];
const runId = randomBytes(4).toString('hex');
const fixtureSlug = `admin-auth-test-${runId}`;
const fixtureEmail = `admin-auth-test-${runId}@example.com`;

/** ออร์เดอร์ทดสอบ 1 รายการ (สถานะยกเลิก) ไว้พิสูจน์ว่าอ่านไม่ได้จริง ไม่ใช่แค่ตารางว่าง */
async function createFixtureOrder(): Promise<void> {
  const product = await service
    .from('products')
    .insert({ slug: fixtureSlug, name: 'ทดสอบหลังบ้าน (ลบได้)', price_satang: 100, status: 'draft' })
    .select('id')
    .single();
  if (product.error) throw new Error(`สร้างสินค้าทดสอบไม่ได้: ${product.error.message}`);
  const order = await service.from('orders').insert({
    access_token_hash: randomBytes(32).toString('hex'),
    product_id: product.data.id,
    product_name_snapshot: 'ทดสอบหลังบ้าน',
    amount_satang: 100,
    customer_name: 'ทดสอบหลังบ้าน',
    customer_email: fixtureEmail,
    status: 'cancelled',
    consent_privacy: true,
  });
  if (order.error) throw new Error(`สร้างออร์เดอร์ทดสอบไม่ได้: ${order.error.message}`);
}

async function removeFixtureOrder(): Promise<void> {
  const o = await service.from('orders').delete().eq('customer_email', fixtureEmail);
  const p = await service.from('products').delete().eq('slug', fixtureSlug);
  if (o.error || p.error) console.error(`⚠️ ลบข้อมูลทดสอบไม่ครบ ค้นหาคำว่า ${fixtureSlug} ใน Dashboard แล้วลบเอง`);
}

async function createTempUser(label: string, admin: boolean): Promise<TempUser> {
  const email = `admin-auth-test-${label}-${randomBytes(4).toString('hex')}@example.com`;
  const password = randomBytes(24).toString('base64url');
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser: ${error?.message}`);
  created.push(data.user.id);
  if (admin) {
    const { error: e } = await service.from('admins').insert({ user_id: data.user.id, email });
    if (e) throw new Error(`insert admins: ${e.message}`);
  }
  return { id: data.user.id, email, password };
}

async function signIn(user: TempUser): Promise<SupabaseClient> {
  const client = newClient();
  const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
  if (error) throw new Error(`signIn: ${error.message}`);
  return client;
}

/** ตั้ง TOTP + ยืนยันรหัส → session เป็น aal2 */
async function upgradeToAal2(client: SupabaseClient): Promise<void> {
  const { data, error } = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'test' });
  if (error) throw new Error(`enroll: ${error.message}`);
  const { error: e } = await client.auth.mfa.challengeAndVerify({ factorId: data.id, code: totp(data.totp.secret) });
  if (e) throw new Error(`verify: ${e.message}`);
}

async function snapshot(client: SupabaseClient) {
  const isAdmin = await client.rpc('is_admin');
  const orders = await client.from('orders').select('id');
  const privateSettings = await client.from('settings').select('key').eq('is_public', false);
  const admins = await client.from('admins').select('id');
  return {
    isAdmin: isAdmin.data === true,
    orders: orders.data?.length ?? 0,
    privateSettings: privateSettings.data?.length ?? 0,
    admins: admins.data?.length ?? 0,
  };
}

async function main(): Promise<void> {
  await createFixtureOrder();
  const realOrders = (await service.from('orders').select('id', { count: 'exact', head: true })).count ?? 0;
  const realPrivateSettings =
    (await service.from('settings').select('key', { count: 'exact', head: true }).eq('is_public', false)).count ?? 0;
  console.log(`ข้อมูลจริง (นับด้วย service_role): ออร์เดอร์ ${realOrders} แถว, ค่าตั้งค่าส่วนตัว ${realPrivateSettings} แถว\n`);

  const adminUser = await createTempUser('admin', true);
  const otherUser = await createTempUser('other', false);

  console.log('— ไม่ล็อกอิน —');
  const anon = await snapshot(newClient());
  check('is_admin() = false', !anon.isAdmin);
  check('อ่านออร์เดอร์ไม่ได้', anon.orders === 0);

  console.log('\n— แอดมิน ผ่านรหัสผ่านแล้ว แต่ยังไม่ใส่รหัส 6 หลัก (aal1) —');
  const adminClient = await signIn(adminUser);
  const aal1 = await snapshot(adminClient);
  check('is_admin() = false', !aal1.isAdmin);
  check('อ่านออร์เดอร์ไม่ได้', aal1.orders === 0, `ได้ ${aal1.orders} แถว`);
  check('อ่านค่าตั้งค่าส่วนตัวไม่ได้', aal1.privateSettings === 0);
  check('อ่านตาราง admins ไม่ได้', aal1.admins === 0);
  const audit1 = await adminClient.from('audit_log').insert({ action: 'test.should_fail' });
  check('เขียน audit_log ไม่ได้', Boolean(audit1.error));

  console.log('\n— บัญชีที่ไม่อยู่ในตาราง admins แม้ผ่านรหัส 6 หลักแล้ว (aal2) —');
  const otherClient = await signIn(otherUser);
  await upgradeToAal2(otherClient);
  const other = await snapshot(otherClient);
  check('is_admin() = false', !other.isAdmin);
  check('อ่านออร์เดอร์ไม่ได้', other.orders === 0, `ได้ ${other.orders} แถว`);
  check('อ่านค่าตั้งค่าส่วนตัวไม่ได้', other.privateSettings === 0);

  console.log('\n— แอดมินจริง ผ่านรหัส 6 หลักแล้ว (aal2) —');
  await upgradeToAal2(adminClient);
  const aal2 = await snapshot(adminClient);
  check('is_admin() = true', aal2.isAdmin);
  check('อ่านออร์เดอร์ได้ครบ', aal2.orders === realOrders && realOrders > 0, `${aal2.orders}/${realOrders}`);
  check('อ่านค่าตั้งค่าส่วนตัวได้', aal2.privateSettings === realPrivateSettings);
  const { data: aal } = await adminClient.auth.mfa.getAuthenticatorAssuranceLevel();
  const amr = (aal?.currentAuthenticationMethods ?? []) as Array<{ method?: string; timestamp?: number }>;
  check(
    'JWT มีเวลาล็อกอินด้วยรหัสผ่าน (ใช้นับ 8 ชั่วโมง)',
    amr.some((e) => e.method === 'password' && typeof e.timestamp === 'number'),
  );
}

try {
  await main();
} catch (error) {
  failed += 1;
  console.error('❌ สคริปต์หยุดกลางทาง:', error instanceof Error ? error.message : error);
} finally {
  await removeFixtureOrder();
  for (const id of created) {
    const { error } = await service.auth.admin.deleteUser(id);
    if (error) console.error(`⚠️ ลบผู้ใช้ทดสอบ ${id} ไม่สำเร็จ ลบเองใน Supabase > Authentication > Users`);
  }
  console.log(`\nผ่าน ${passed} ข้อ, ไม่ผ่าน ${failed} ข้อ (ลบผู้ใช้ทดสอบ ${created.length} คนแล้ว)`);
  process.exitCode = failed > 0 ? 1 : 0;
}
