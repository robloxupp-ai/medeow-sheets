/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (อ่านลิงก์ทำสำเนาจาก product_secrets)
 * ============================================================================
 *
 * อ่าน/แก้ออร์เดอร์ในหลังบ้านด้วย Supabase client ที่ใช้ "session ของแอดมินเอง" (locals.admin.supabase)
 * ไม่ใช้ service_role: RLS (is_admin() = aal2 + อยู่ในตาราง admins) ตรวจซ้ำอีกชั้นทุกคำสั่ง (กติกาข้อ 9)
 *
 * - ใช้ query builder เท่านั้น ไม่ต่อสตริง SQL และไม่ใช้ .or() ที่ต้องต่อสตริงตัวกรอง (กติกาข้อ 6)
 * - ระบุคอลัมน์ทุกครั้ง ไม่ select('*')
 * - error ของฐานข้อมูลโยนเป็นข้อความภายใน (ผู้เรียกตอบแอดมินด้วยข้อความกลางๆ)
 * - ห้าม console.log ลิงก์ทำสำเนา
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ORDER_STATUSES, type OrderStatus } from '../../orders/format';
import type { OrderSearch, StatusFilter } from './schemas';
import {
  ORDERS_PAGE_SIZE,
  planOrdersPage,
  type AdminOrderRepository,
  type AuditEntry,
  type StatusPatch,
  type UpdateOutcome,
} from './service';

const SLIP_BUCKET = 'slips';
/** อายุ signed URL ของรูปสลิป (วินาที) */
export const SLIP_URL_TTL_SECONDS = 60;

class AdminOrderStoreError extends Error {
  constructor(where: string, error: unknown) {
    const e = (error ?? {}) as { code?: unknown; message?: unknown };
    super(`admin orders ${where}: ${[e.code, e.message].filter((part) => typeof part === 'string').join(' ')}`);
    this.name = 'AdminOrderStoreError';
  }
}

const statusSchema = z.enum(ORDER_STATUSES);

/* ---------------------------------------------------------------------------
 * รายการ
 * ------------------------------------------------------------------------- */

const LIST_COLUMNS = 'code, created_at, product_name_snapshot, amount_satang, customer_name, customer_email, status';

const listRowSchema = z.object({
  code: z.string(),
  created_at: z.string(),
  product_name_snapshot: z.string(),
  amount_satang: z.number().int(),
  customer_name: z.string(),
  customer_email: z.string(),
  status: statusSchema,
});

export interface AdminOrderListItem {
  code: string;
  createdAt: string;
  productName: string;
  amountSatang: number;
  customerName: string;
  customerEmail: string;
  status: OrderStatus;
}

function toListItem(row: unknown): AdminOrderListItem {
  const r = listRowSchema.parse(row);
  return {
    code: r.code,
    createdAt: r.created_at,
    productName: r.product_name_snapshot,
    amountSatang: r.amount_satang,
    customerName: r.customer_name,
    customerEmail: r.customer_email,
    status: r.status,
  };
}

type Group = { status?: OrderStatus; notStatus?: OrderStatus; ascending: boolean };

export async function listOrders(
  supabase: SupabaseClient,
  params: { status: StatusFilter; search: OrderSearch; page: number },
): Promise<{ items: AdminOrderListItem[]; total: number }> {
  const base = (group: Group, head: boolean) => {
    let query = supabase
      .from('orders')
      .select(head ? 'code' : LIST_COLUMNS, head ? { count: 'exact', head: true } : { count: 'exact' });
    if (group.status) query = query.eq('status', group.status);
    if (group.notStatus) query = query.neq('status', group.notStatus);
    if (params.search?.kind === 'email') query = query.ilike('customer_email', params.search.pattern);
    if (params.search?.kind === 'code') query = query.ilike('code', params.search.pattern);
    return query;
  };

  const fetchRange = async (group: Group, from: number, to: number) => {
    const { data, error, count } = await base(group, false)
      .order('created_at', { ascending: group.ascending })
      .order('code', { ascending: true })
      .range(from, to);
    if (error) throw new AdminOrderStoreError('list', error);
    return { items: (data ?? []).map(toListItem), count: count ?? 0 };
  };

  const countOf = async (group: Group) => {
    const { count, error } = await base(group, true);
    if (error) throw new AdminOrderStoreError('count', error);
    return count ?? 0;
  };

  const start = (params.page - 1) * ORDERS_PAGE_SIZE;

  if (params.status !== 'all') {
    // กรองสถานะเดียว: "รอตรวจสลิป" เก่าสุดก่อน (คิวรอตรวจ) สถานะอื่นใหม่สุดก่อน
    const group = { status: params.status, ascending: params.status === 'slip_uploaded' };
    const { items, count } = await fetchRange(group, start, start + ORDERS_PAGE_SIZE - 1);
    return { items, total: count };
  }

  // ไม่กรอง: "รอตรวจสลิป" ขึ้นก่อน แล้วตามด้วยสถานะอื่น
  const waiting: Group = { status: 'slip_uploaded', ascending: true };
  const others: Group = { notStatus: 'slip_uploaded', ascending: false };
  const [waitingCount, othersCount] = await Promise.all([countOf(waiting), countOf(others)]);
  const plan = planOrdersPage(params.page, waitingCount);
  const [first, rest] = await Promise.all([
    plan.first ? fetchRange(waiting, plan.first.from, plan.first.to) : null,
    plan.rest && plan.rest.from < othersCount ? fetchRange(others, plan.rest.from, plan.rest.to) : null,
  ]);
  return { items: [...(first?.items ?? []), ...(rest?.items ?? [])], total: waitingCount + othersCount };
}

/** จำนวนออร์เดอร์ที่รอตรวจสลิป (ป้ายตัวเลขในเมนู) */
export async function countAwaitingReview(supabase: SupabaseClient): Promise<number> {
  const { count, error } = await supabase
    .from('orders')
    .select('code', { count: 'exact', head: true })
    .eq('status', 'slip_uploaded');
  if (error) throw new AdminOrderStoreError('count waiting', error);
  return count ?? 0;
}

/* ---------------------------------------------------------------------------
 * รายละเอียด
 * ------------------------------------------------------------------------- */

const DETAIL_COLUMNS =
  'code, created_at, updated_at, product_id, product_name_snapshot, amount_satang, customer_name, customer_email, ' +
  'status, slip_path, slip_upload_count, transfer_at, bank_ref, verified_at, delivered_at, reject_reason, admin_note';

const detailRowSchema = listRowSchema.extend({
  updated_at: z.string(),
  product_id: z.string(),
  slip_path: z.string().nullable(),
  slip_upload_count: z.number().int(),
  transfer_at: z.string().nullable(),
  bank_ref: z.string().nullable(),
  verified_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  reject_reason: z.string().nullable(),
  admin_note: z.string().nullable(),
});

export interface AdminOrderDetail extends AdminOrderListItem {
  updatedAt: string;
  productId: string;
  slipPath: string | null;
  slipUploadCount: number;
  transferAt: string | null;
  bankRef: string | null;
  verifiedAt: string | null;
  deliveredAt: string | null;
  rejectReason: string | null;
  adminNote: string | null;
}

export async function getOrderDetail(supabase: SupabaseClient, code: string): Promise<AdminOrderDetail | null> {
  const { data, error } = await supabase.from('orders').select(DETAIL_COLUMNS).eq('code', code).maybeSingle();
  if (error) throw new AdminOrderStoreError('detail', error);
  if (!data) return null;
  const r = detailRowSchema.parse(data);
  return {
    ...toListItem(r),
    updatedAt: r.updated_at,
    productId: r.product_id,
    slipPath: r.slip_path,
    slipUploadCount: r.slip_upload_count,
    transferAt: r.transfer_at,
    bankRef: r.bank_ref,
    verifiedAt: r.verified_at,
    deliveredAt: r.delivered_at,
    rejectReason: r.reject_reason,
    adminNote: r.admin_note,
  };
}

/** audit_log ของออร์เดอร์นี้ (ใช้ทำไทม์ไลน์) */
export async function getOrderAudits(supabase: SupabaseClient, code: string): Promise<AuditEntry[]> {
  const { data, error } = await supabase
    .from('audit_log')
    .select('action, created_at')
    .eq('target_table', 'orders')
    .eq('target_id', code)
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) throw new AdminOrderStoreError('audits', error);
  return z
    .array(z.object({ action: z.string(), created_at: z.string() }))
    .parse(data ?? [])
    .map((row) => ({ action: row.action, createdAt: row.created_at }));
}

/**
 * signed URL ของรูปสลิป อายุ 60 วินาที สร้างฝั่งเซิร์ฟเวอร์ด้วย session ของแอดมิน
 * (bucket slips เป็นส่วนตัว policy ของ storage ยอมเฉพาะ is_admin()) คืน null ถ้าไม่มีไฟล์แล้ว
 */
export async function createSlipUrl(supabase: SupabaseClient, slipPath: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from(SLIP_BUCKET).createSignedUrl(slipPath, SLIP_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    console.warn('[admin/orders] slip signed url failed:', error?.message ?? 'no url');
    return null;
  }
  return data.signedUrl;
}

/* ---------------------------------------------------------------------------
 * ลิงก์ทำสำเนา (ใช้เฉพาะขั้นส่งไฟล์ = สถานะ verified เท่านั้น)
 * ------------------------------------------------------------------------- */

export interface DeliveryItem {
  /** id ของสินค้า (ชิ้นในชุดที่หาไม่พบ = null) ใช้ทำลิงก์ไปหน้าแก้สินค้า */
  productId: string | null;
  name: string;
  /** null = ยังไม่ได้ใส่ลิงก์ของสินค้านี้ในหลังบ้าน */
  url: string | null;
}

const productRowSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  type: z.enum(['single', 'bundle']),
  bundle_items: z.array(z.string()),
});

/** รายการสินค้าและลิงก์ทำสำเนาของออร์เดอร์ (ชุดรวม = ทุกชิ้นในชุด เรียงตามลำดับใน bundle_items) */
export async function getDeliveryItems(supabase: SupabaseClient, productId: string): Promise<DeliveryItem[]> {
  const { data: productData, error: productError } = await supabase
    .from('products')
    .select('id, slug, name, type, bundle_items')
    .eq('id', productId)
    .maybeSingle();
  if (productError) throw new AdminOrderStoreError('delivery product', productError);
  if (!productData) return [];
  const product = productRowSchema.parse(productData);

  let items: Array<{ id: string; name: string }> = [{ id: product.id, name: product.name }];
  if (product.type === 'bundle') {
    const { data, error } = await supabase
      .from('products')
      .select('id, slug, name')
      .in('slug', product.bundle_items);
    if (error) throw new AdminOrderStoreError('delivery bundle items', error);
    const rows = z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() })).parse(data ?? []);
    items = product.bundle_items.map((slug) => {
      const row = rows.find((r) => r.slug === slug);
      return row ? { id: row.id, name: row.name } : { id: '', name: slug };
    });
  }

  const ids = items.map((item) => item.id).filter(Boolean);
  const { data: secretData, error: secretError } = ids.length
    ? await supabase.from('product_secrets').select('product_id, copy_url').in('product_id', ids)
    : { data: [], error: null };
  if (secretError) throw new AdminOrderStoreError('delivery secrets', secretError);
  const secrets = z.array(z.object({ product_id: z.string(), copy_url: z.string() })).parse(secretData ?? []);

  return items.map((item) => ({
    productId: item.id || null,
    name: item.name,
    url: secrets.find((s) => s.product_id === item.id)?.copy_url ?? null,
  }));
}

/* ---------------------------------------------------------------------------
 * เปลี่ยนสถานะ / โน้ต / audit (AdminOrderRepository ของจริง)
 * ------------------------------------------------------------------------- */

function patchColumns(patch: StatusPatch): Record<string, string> {
  switch (patch.status) {
    case 'verified':
      return { status: 'verified', bank_ref: patch.bankRef, verified_at: patch.verifiedAt };
    case 'rejected':
      return { status: 'rejected', reject_reason: patch.rejectReason };
    case 'delivered':
      return { status: 'delivered', delivered_at: patch.deliveredAt };
  }
}

export function createAdminOrderRepository(supabase: SupabaseClient): AdminOrderRepository {
  return {
    async getStatus(code) {
      const { data, error } = await supabase.from('orders').select('status').eq('code', code).maybeSingle();
      if (error) throw new AdminOrderStoreError('status', error);
      return data ? statusSchema.parse((data as { status: unknown }).status) : null;
    },

    async findCodeByBankRef(bankRef, exceptCode) {
      const { data, error } = await supabase
        .from('orders')
        .select('code')
        .eq('bank_ref', bankRef)
        .neq('code', exceptCode)
        .limit(1);
      if (error) throw new AdminOrderStoreError('bank_ref lookup', error);
      const row = (data ?? [])[0] as { code?: unknown } | undefined;
      return typeof row?.code === 'string' ? row.code : null;
    },

    async updateStatus(code, from, patch): Promise<UpdateOutcome> {
      // WHERE code = ? AND status = from: ถ้ามีคนเปลี่ยนไปก่อน จะไม่มีแถวถูกแก้
      const { data, error } = await supabase
        .from('orders')
        .update(patchColumns(patch))
        .eq('code', code)
        .eq('status', from)
        .select('code');
      if (error) {
        if (error.code === '23505' && patch.status === 'verified') return 'duplicate_bank_ref';
        throw new AdminOrderStoreError('update status', error);
      }
      return (data ?? []).length === 1 ? 'updated' : 'stale';
    },

    async saveNote(code, note) {
      const { data, error } = await supabase.from('orders').update({ admin_note: note }).eq('code', code).select('code');
      if (error) throw new AdminOrderStoreError('save note', error);
      return (data ?? []).length === 1;
    },

    async audit(action, code, detail) {
      const { error } = await supabase
        .from('audit_log')
        .insert({ action, target_table: 'orders', target_id: code, detail });
      if (error) throw new AdminOrderStoreError('audit', error);
    },
  };
}
