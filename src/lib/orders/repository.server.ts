/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (ใช้ service_role ผ่าน service.server.ts)
 * ============================================================================
 *
 * OrderRepository ตัวจริง: อ่าน/เขียนตาราง orders, products, settings และ bucket slips
 * ด้วย Supabase client สิทธิ์ service_role (ลูกค้าไม่ได้ล็อกอิน RLS จึงไม่ให้ anon เขียนอะไรเลย)
 *
 * - ใช้ query builder ของ Supabase เท่านั้น ไม่ต่อสตริง SQL เอง (กติกาข้อ 6)
 * - ระบุคอลัมน์ทุกครั้ง ไม่ใช้ select('*') (ไม่ดึงลิงก์ทำสำเนาหรือข้อมูลที่ไม่ใช้)
 * - error จากฐานข้อมูลโยนต่อเป็นข้อความภายใน (ผู้เรียกต้องจับแล้วตอบลูกค้าด้วยข้อความกลางๆ กติกาข้อ 10)
 */
import { z } from 'zod';
import { getServiceSupabase } from '../supabase/service.server';
import { ORDER_STATUSES, PENDING_STATUSES } from './format';
import type {
  InsertOutcome,
  NewOrder,
  OrderRecord,
  OrderRepository,
  OrderSettings,
  ProductForSale,
  SlipUpdate,
} from './service';

const SLIP_BUCKET = 'slips';

const ORDER_COLUMNS =
  'id, code, access_token_hash, product_name_snapshot, amount_satang, customer_email, status, ' +
  'slip_path, slip_upload_count, transfer_at, reject_reason, created_at';

const orderRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  access_token_hash: z.string(),
  product_name_snapshot: z.string(),
  amount_satang: z.number().int(),
  customer_email: z.string(),
  status: z.enum(ORDER_STATUSES),
  slip_path: z.string().nullable(),
  slip_upload_count: z.number().int(),
  transfer_at: z.string().nullable(),
  reject_reason: z.string().nullable(),
  created_at: z.string(),
});

const productRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  price_satang: z.number().int().positive(),
  status: z.enum(['draft', 'available', 'coming_soon']),
});

/** ค่าเริ่มต้นเมื่ออ่านค่าตั้งค่าไม่ได้: ปิดร้านไว้ก่อน (ปลอดภัยกว่า) */
const settingsSchema = z.object({
  shop_open: z.boolean().catch(false),
  delivery_promise: z.string().max(100).catch(''),
  order_expiry_hours: z.number().min(1).max(720).catch(24),
});

class OrderStoreError extends Error {
  constructor(where: string, error: unknown) {
    const e = (error ?? {}) as { code?: unknown; message?: unknown };
    super(`orders ${where}: ${[e.code, e.message].filter((part) => typeof part === 'string').join(' ')}`);
    this.name = 'OrderStoreError';
  }
}

function toRecord(row: unknown): OrderRecord {
  const r = orderRowSchema.parse(row);
  return {
    id: r.id,
    code: r.code,
    accessTokenHash: r.access_token_hash,
    productName: r.product_name_snapshot,
    amountSatang: r.amount_satang,
    customerEmail: r.customer_email,
    status: r.status,
    slipPath: r.slip_path,
    slipUploadCount: r.slip_upload_count,
    transferAt: r.transfer_at ? new Date(r.transfer_at) : null,
    rejectReason: r.reject_reason,
    createdAt: new Date(r.created_at),
  };
}

export function createSupabaseOrderRepository(): OrderRepository {
  const db = getServiceSupabase();

  return {
    async getProductForSale(slug): Promise<ProductForSale | null> {
      const { data, error } = await db
        .from('products')
        .select('id, name, price_satang, status')
        .eq('slug', slug)
        .maybeSingle();
      if (error) throw new OrderStoreError('product', error);
      if (!data) return null;
      const row = productRowSchema.parse(data);
      return { id: row.id, name: row.name, priceSatang: row.price_satang, status: row.status };
    },

    async getOrderSettings(): Promise<OrderSettings> {
      const { data, error } = await db
        .from('settings')
        .select('key, value')
        .in('key', ['shop_open', 'delivery_promise', 'order_expiry_hours']);
      if (error) throw new OrderStoreError('settings', error);
      const map: Record<string, unknown> = {};
      for (const row of data ?? []) map[row.key as string] = row.value;
      const parsed = settingsSchema.parse(map);
      return {
        shopOpen: parsed.shop_open,
        deliveryPromise: parsed.delivery_promise.trim() || null,
        orderExpiryHours: parsed.order_expiry_hours,
      };
    },

    async listPendingAmounts(min, max) {
      const { data, error } = await db
        .from('orders')
        .select('amount_satang')
        .in('status', [...PENDING_STATUSES])
        .gte('amount_satang', min)
        .lte('amount_satang', max);
      if (error) throw new OrderStoreError('pending amounts', error);
      return (data ?? []).map((row) => Number(row.amount_satang));
    },

    async countAwaitingByIp(ipHash) {
      const { count, error } = await db
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('ip_hash', ipHash)
        .eq('status', 'awaiting_payment');
      if (error) throw new OrderStoreError('count by ip', error);
      return count ?? 0;
    },

    async insertOrder(order: NewOrder): Promise<InsertOutcome> {
      const { error } = await db.from('orders').insert({
        code: order.code,
        access_token_hash: order.accessTokenHash,
        product_id: order.productId,
        product_name_snapshot: order.productName,
        amount_satang: order.amountSatang,
        customer_name: order.customerName,
        customer_email: order.customerEmail,
        ip_hash: order.ipHash,
        consent_privacy: true,
      });
      if (!error) return 'ok';
      // 23505 = ชน unique (ดูชื่อ index/constraint ใน migration)
      if (error.code === '23505') {
        const text = `${error.message} ${error.details ?? ''}`;
        if (text.includes('orders_pending_amount_key')) return 'duplicate_amount';
        if (text.includes('orders_code_key')) return 'duplicate_code';
      }
      throw new OrderStoreError('insert', error);
    },

    async findOrderByCode(code) {
      const { data, error } = await db.from('orders').select(ORDER_COLUMNS).eq('code', code).maybeSingle();
      if (error) throw new OrderStoreError('find', error);
      return data ? toRecord(data) : null;
    },

    async uploadSlipFile(path, file, contentType) {
      const { error } = await db.storage
        .from(SLIP_BUCKET)
        .upload(path, file, { contentType, upsert: false, cacheControl: 'private, max-age=0' });
      if (error) throw new OrderStoreError('upload slip', error);
    },

    async removeSlipFile(path) {
      const { error } = await db.storage.from(SLIP_BUCKET).remove([path]);
      if (error) throw new OrderStoreError('remove slip', error);
    },

    async recordSlip(orderId, expectedCount, update: SlipUpdate) {
      const { data, error } = await db
        .from('orders')
        .update({
          slip_path: update.slipPath,
          transfer_at: update.transferAt.toISOString(),
          slip_upload_count: update.slipUploadCount,
          status: 'slip_uploaded',
        })
        .eq('id', orderId)
        .eq('slip_upload_count', expectedCount)
        .in('status', [...PENDING_STATUSES])
        .select('id');
      if (error) throw new OrderStoreError('record slip', error);
      return (data ?? []).length === 1;
    },

    async cancelAwaitingCreatedBefore(before) {
      const { data, error } = await db
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('status', 'awaiting_payment')
        .lt('created_at', before.toISOString())
        .select('id');
      if (error) throw new OrderStoreError('cancel expired', error);
      return (data ?? []).length;
    },
  };
}
