/**
 * ขั้นตอนของระบบสั่งซื้อ (ไม่ผูกกับ Supabase โดยตรง: รับ OrderRepository เข้ามา เทสต์ด้วยตัวปลอมได้)
 *
 * กติกาที่ไฟล์นี้รับผิดชอบ (ดู CLAUDE.md):
 *   - ข้อ 5: ราคาอ่านจากฐานข้อมูลด้วย slug ทุกครั้ง ไม่รับราคาจากเบราว์เซอร์
 *   - ข้อ 8: ไฟล์สลิปตรวจ magic bytes, ตั้งชื่อสุ่ม, เก็บใน bucket ส่วนตัว
 *   - เดารหัสออร์เดอร์อย่างเดียวเปิดหน้าของคนอื่นไม่ได้ ต้องมีโทเคนลับ
 *   - เช็กสถานะ: รหัสไม่มี / อีเมลไม่ตรง ตอบเหมือนกันทุกกรณี
 * ข้อมูลที่ส่งเข้ามา (slug, ชื่อ, อีเมล, วันเวลา) ต้องผ่าน zod ใน guardForm มาแล้ว
 */
import { checkUploadedFile, IMAGE_TYPES, randomFileName } from '../security/files';
import {
  generateAccessToken,
  generateOrderCode,
  hashAccessToken,
  pickUniqueAmount,
  constantTimeEqual,
  verifyAccessToken,
  MAX_EXTRA_SATANG,
  MIN_EXTRA_SATANG,
  ORDER_CODE_PATTERN,
} from './codes';
import { describeStatus, PENDING_STATUSES, type OrderStatus, type StatusView } from './format';

// ---------------------------------------------------------------------------
// ชนิดข้อมูล + ช่องทางเข้าถึงฐานข้อมูล
// ---------------------------------------------------------------------------

export interface ProductForSale {
  id: string;
  name: string;
  priceSatang: number;
  status: 'draft' | 'available' | 'coming_soon';
}

export interface OrderSettings {
  shopOpen: boolean;
  deliveryPromise: string | null;
  orderExpiryHours: number;
}

export interface OrderRecord {
  id: string;
  code: string;
  accessTokenHash: string;
  productName: string;
  amountSatang: number;
  customerEmail: string;
  status: OrderStatus;
  slipPath: string | null;
  slipUploadCount: number;
  transferAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
}

export interface NewOrder {
  code: string;
  accessTokenHash: string;
  productId: string;
  productName: string;
  amountSatang: number;
  customerName: string;
  customerEmail: string;
  ipHash: string;
}

export type InsertOutcome = 'ok' | 'duplicate_code' | 'duplicate_amount';

export interface SlipUpdate {
  slipPath: string;
  transferAt: Date;
  slipUploadCount: number;
}

/** ทุกอย่างที่ระบบสั่งซื้อทำกับฐานข้อมูลและที่เก็บไฟล์ (ตัวจริงอยู่ใน repository.server.ts) */
export interface OrderRepository {
  getProductForSale(slug: string): Promise<ProductForSale | null>;
  getOrderSettings(): Promise<OrderSettings>;
  /** ยอดของออร์เดอร์ที่ยังค้าง (รอโอน/รอตรวจ) ในช่วง min..max สตางค์ */
  listPendingAmounts(min: number, max: number): Promise<number[]>;
  /** จำนวนออร์เดอร์ "รอโอน" จาก IP (แฮช) นี้ */
  countAwaitingByIp(ipHash: string): Promise<number>;
  insertOrder(order: NewOrder): Promise<InsertOutcome>;
  findOrderByCode(code: string): Promise<OrderRecord | null>;
  uploadSlipFile(path: string, file: Blob, contentType: string): Promise<void>;
  removeSlipFile(path: string): Promise<void>;
  /**
   * บันทึกสลิปแบบมีเงื่อนไข: อัปเดตเฉพาะเมื่อ slip_upload_count ยังเท่ากับ expectedCount
   * และสถานะยังเป็นรอโอน/รอตรวจ (กันกดส่งซ้อนกันแล้วเกินโควตา) คืน false ถ้าไม่ได้อัปเดต
   */
  recordSlip(orderId: string, expectedCount: number, update: SlipUpdate): Promise<boolean>;
  /** เปลี่ยนออร์เดอร์ "รอโอน" ที่สร้างก่อน before เป็น cancelled คืนจำนวนที่เปลี่ยน */
  cancelAwaitingCreatedBefore(before: Date): Promise<number>;
}

export interface Deps {
  now?: () => Date;
  /** แหล่งสุ่ม (เทสต์ใส่ค่าคงที่ได้) */
  fill?: (bytes: Uint8Array) => Uint8Array;
}

// ---------------------------------------------------------------------------
// ค่าคงที่
// ---------------------------------------------------------------------------

/** ออร์เดอร์รอโอนจาก IP เดียวกันได้ไม่เกินเท่านี้ (กันคนกดสั่งรัวๆ จนเศษสตางค์หมด) */
export const MAX_AWAITING_PER_IP = 5;
/** อัปโหลดสลิปได้ไม่เกินกี่ครั้งต่อออร์เดอร์ */
export const MAX_SLIP_UPLOADS = 3;
/** ลองสุ่มใหม่ได้กี่รอบ เมื่อรหัส/ยอดชนกับออร์เดอร์อื่นพอดี */
const MAX_INSERT_ATTEMPTS = 6;
/** ยอมให้เวลาโอนเร็วกว่าเวลาสั่งซื้อได้เท่านี้ (นาฬิกาในมือถือลูกค้าอาจคลาดเคลื่อน) */
const TRANSFER_CLOCK_SKEW_MS = 60 * 60_000;
/** เวลาโอนช้ากว่าเวลาปัจจุบันได้ไม่เกินเท่านี้ */
const TRANSFER_FUTURE_SKEW_MS = 15 * 60_000;

// ---------------------------------------------------------------------------
// สร้างออร์เดอร์
// ---------------------------------------------------------------------------

export type CreateOrderResult =
  | { ok: true; code: string; token: string; amountSatang: number }
  | { ok: false; reason: 'unavailable' | 'closed' | 'too_many_pending' | 'busy' };

export interface CreateOrderInput {
  slug: string;
  name: string;
  email: string;
  ipHash: string;
}

export async function createOrder(
  repo: OrderRepository,
  input: CreateOrderInput,
  deps: Deps = {},
): Promise<CreateOrderResult> {
  // ราคาและสถานะสินค้าอ่านจากฐานข้อมูลใหม่ทุกครั้ง (ไม่ใช้แคชของหน้าร้าน และไม่รับจากเบราว์เซอร์)
  const [product, settings] = await Promise.all([
    repo.getProductForSale(input.slug),
    repo.getOrderSettings(),
  ]);
  if (!product || product.status !== 'available') return { ok: false, reason: 'unavailable' };
  if (!settings.shopOpen) return { ok: false, reason: 'closed' };

  if ((await repo.countAwaitingByIp(input.ipHash)) >= MAX_AWAITING_PER_IP) {
    return { ok: false, reason: 'too_many_pending' };
  }

  const token = generateAccessToken(deps.fill);
  const accessTokenHash = await hashAccessToken(token);
  let code = generateOrderCode(deps.fill);

  for (let attempt = 0; attempt < MAX_INSERT_ATTEMPTS; attempt += 1) {
    const taken = await repo.listPendingAmounts(
      product.priceSatang + MIN_EXTRA_SATANG,
      product.priceSatang + MAX_EXTRA_SATANG,
    );
    const amountSatang = pickUniqueAmount(product.priceSatang, taken, deps.fill);
    if (amountSatang === null) return { ok: false, reason: 'busy' };

    const outcome = await repo.insertOrder({
      code,
      accessTokenHash,
      productId: product.id,
      productName: product.name,
      amountSatang,
      customerName: input.name,
      customerEmail: input.email,
      ipHash: input.ipHash,
    });
    if (outcome === 'ok') return { ok: true, code, token, amountSatang };
    // ชน unique: รหัสซ้ำ → สุ่มรหัสใหม่ / ยอดซ้ำ (มีคนสั่งพร้อมกันพอดี) → อ่านยอดที่ใช้แล้วใหม่แล้วสุ่มอีกรอบ
    if (outcome === 'duplicate_code') code = generateOrderCode(deps.fill);
  }
  return { ok: false, reason: 'busy' };
}

// ---------------------------------------------------------------------------
// เปิดออร์เดอร์ด้วยรหัส + โทเคน (หน้าชำระเงิน / หน้าขอบคุณ / แนบสลิป)
// ---------------------------------------------------------------------------

export interface CustomerOrder {
  order: OrderRecord;
  settings: OrderSettings;
  /** หมดเวลาโอนแล้ว (cron อาจยังไม่ได้เปลี่ยนสถานะ ให้ถือว่ายกเลิก) */
  expired: boolean;
  /** เวลาที่ออร์เดอร์รอโอนจะหมดอายุ */
  expiresAt: Date;
  /** สถานะที่ใช้แสดงผล (รอโอนที่หมดเวลาแล้ว = cancelled) */
  effectiveStatus: OrderStatus;
  /** แนบสลิปได้อีกหรือไม่ */
  canUploadSlip: boolean;
  slipUploadsLeft: number;
}

export function expiryOf(order: OrderRecord, settings: OrderSettings): Date {
  return new Date(order.createdAt.getTime() + settings.orderExpiryHours * 3_600_000);
}

/**
 * คืนออร์เดอร์เมื่อรหัสถูกรูปแบบ มีอยู่จริง และโทเคนตรงกับแฮชที่เก็บไว้ ไม่งั้นคืน null
 * (ไม่บอกว่าผิดเพราะอะไร หน้าเว็บตอบ 404 เหมือนกันทุกกรณี)
 */
export async function openCustomerOrder(
  repo: OrderRepository,
  code: unknown,
  token: unknown,
  deps: Deps = {},
): Promise<CustomerOrder | null> {
  if (typeof code !== 'string' || !ORDER_CODE_PATTERN.test(code)) return null;
  const order = await repo.findOrderByCode(code);
  if (!order) {
    // ใช้เวลาใกล้เคียงกรณีที่มีออร์เดอร์ (คำนวณแฮชทิ้ง) ไม่ให้เดาจากเวลาตอบว่ารหัสนี้มีจริงไหม
    await verifyAccessToken(token, '0'.repeat(64));
    return null;
  }
  if (!(await verifyAccessToken(token, order.accessTokenHash))) return null;

  const settings = await repo.getOrderSettings();
  const now = (deps.now ?? (() => new Date()))();
  const expiresAt = expiryOf(order, settings);
  const expired = order.status === 'awaiting_payment' && now >= expiresAt;
  const effectiveStatus: OrderStatus = expired ? 'cancelled' : order.status;
  const slipUploadsLeft = Math.max(0, MAX_SLIP_UPLOADS - order.slipUploadCount);
  const canUploadSlip = PENDING_STATUSES.includes(effectiveStatus) && slipUploadsLeft > 0;
  return { order, settings, expired, expiresAt, effectiveStatus, canUploadSlip, slipUploadsLeft };
}

// ---------------------------------------------------------------------------
// แนบสลิป
// ---------------------------------------------------------------------------

export type AttachSlipResult =
  | { ok: true; code: string }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'not_allowed'; status: OrderStatus }
  | { ok: false; reason: 'limit' }
  | { ok: false; reason: 'conflict' }
  | { ok: false; reason: 'field'; field: 'slip' | 'transfer_at'; message: string };

export interface AttachSlipInput {
  code: string;
  token: string;
  file: unknown;
  transferAt: Date;
}

export async function attachSlip(
  repo: OrderRepository,
  input: AttachSlipInput,
  deps: Deps = {},
): Promise<AttachSlipResult> {
  const opened = await openCustomerOrder(repo, input.code, input.token, deps);
  if (!opened) return { ok: false, reason: 'not_found' };
  const { order } = opened;

  if (!PENDING_STATUSES.includes(opened.effectiveStatus)) {
    return { ok: false, reason: 'not_allowed', status: opened.effectiveStatus };
  }
  if (opened.slipUploadsLeft <= 0) return { ok: false, reason: 'limit' };

  // ไฟล์: ดูชนิดจาก magic bytes จริง (JPEG/PNG/WebP) ขนาดไม่เกิน 5 MB
  const checked = await checkUploadedFile(input.file, { allowedTypes: IMAGE_TYPES });
  if (!checked.ok) return { ok: false, reason: 'field', field: 'slip', message: checked.error };

  const now = (deps.now ?? (() => new Date()))();
  if (input.transferAt.getTime() < order.createdAt.getTime() - TRANSFER_CLOCK_SKEW_MS) {
    return {
      ok: false,
      reason: 'field',
      field: 'transfer_at',
      message: 'วันเวลาที่โอนต้องอยู่หลังเวลาที่สั่งซื้อ กรุณาตรวจวันเวลาในสลิปอีกครั้ง',
    };
  }
  if (input.transferAt.getTime() > now.getTime() + TRANSFER_FUTURE_SKEW_MS) {
    return {
      ok: false,
      reason: 'field',
      field: 'transfer_at',
      message: 'วันเวลาที่โอนยังมาไม่ถึง กรุณาตรวจวันเวลาในสลิปอีกครั้ง',
    };
  }

  // ชื่อไฟล์สุ่มใหม่ทุกครั้ง ไม่ใช้ชื่อไฟล์จากลูกค้า
  const path = randomFileName(checked.type, now);
  await repo.uploadSlipFile(path, input.file as Blob, checked.type);

  const saved = await repo.recordSlip(order.id, order.slipUploadCount, {
    slipPath: path,
    transferAt: input.transferAt,
    slipUploadCount: order.slipUploadCount + 1,
  });
  if (!saved) {
    // มีคำขออื่นอัปเดตไปก่อน หรือสถานะเปลี่ยนระหว่างทาง: ลบไฟล์ที่เพิ่งอัปโหลดทิ้ง
    await repo.removeSlipFile(path).catch(() => {});
    return { ok: false, reason: 'conflict' };
  }

  // ลบสลิปใบเก่า (ถ้าอัปโหลดซ้ำ) ไม่ให้มีไฟล์ค้างที่ไม่มีออร์เดอร์ไหนอ้างถึง
  if (order.slipPath && order.slipPath !== path) {
    await repo.removeSlipFile(order.slipPath).catch((error: unknown) => {
      console.error('[orders] remove old slip failed:', error instanceof Error ? error.message : error);
    });
  }
  return { ok: true, code: order.code };
}

// ---------------------------------------------------------------------------
// เช็กสถานะด้วยรหัส + อีเมล
// ---------------------------------------------------------------------------

export interface OrderLookupResult {
  code: string;
  productName: string;
  amountSatang: number;
  status: OrderStatus;
  view: StatusView;
}

/** คืน null ถ้ารหัสไม่มีหรืออีเมลไม่ตรง (ผู้เรียกต้องตอบข้อความเดียวกันทั้งสองกรณี) */
export async function lookupOrderStatus(
  repo: OrderRepository,
  code: string,
  email: string,
  deps: Deps = {},
): Promise<OrderLookupResult | null> {
  if (!ORDER_CODE_PATTERN.test(code)) return null;
  const order = await repo.findOrderByCode(code);
  const emailMatches = constantTimeEqual(
    (order?.customerEmail ?? '').toLowerCase(),
    email.toLowerCase(),
  );
  if (!order || !emailMatches) return null;

  const settings = await repo.getOrderSettings();
  const now = (deps.now ?? (() => new Date()))();
  const expired = order.status === 'awaiting_payment' && now >= expiryOf(order, settings);
  const status: OrderStatus = expired ? 'cancelled' : order.status;
  return {
    code: order.code,
    productName: order.productName,
    amountSatang: order.amountSatang,
    status,
    view: describeStatus(status, order.rejectReason),
  };
}

// ---------------------------------------------------------------------------
// ยกเลิกออร์เดอร์ค้าง (Cron ทุกชั่วโมง)
// ---------------------------------------------------------------------------

export async function cancelExpiredOrders(repo: OrderRepository, deps: Deps = {}): Promise<number> {
  const settings = await repo.getOrderSettings();
  const now = (deps.now ?? (() => new Date()))();
  const before = new Date(now.getTime() - settings.orderExpiryHours * 3_600_000);
  return repo.cancelAwaitingCreatedBefore(before);
}
