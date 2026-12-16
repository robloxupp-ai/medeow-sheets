/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (อ่าน/เขียนลิงก์ทำสำเนาใน product_secrets)
 * ============================================================================
 *
 * อ่าน/แก้สินค้าในหลังบ้านด้วย Supabase client ที่ใช้ "session ของแอดมินเอง" (locals.admin.supabase)
 * ไม่ใช้ service_role: RLS (is_admin() = aal2 + อยู่ในตาราง admins) ตรวจซ้ำทุกคำสั่ง (กติกาข้อ 9)
 * รวมถึงการอัปโหลดรูปเข้า bucket product-images (policy medeow_storage_admin_insert)
 *
 * - ใช้ query builder เท่านั้น ไม่ต่อสตริง SQL (กติกาข้อ 6) ระบุคอลัมน์ทุกครั้ง
 * - error ของฐานข้อมูลโยนเป็นข้อความภายใน ผู้เรียกตอบแอดมินด้วยข้อความกลางๆ (กติกาข้อ 10)
 * - ห้าม console.log ลิงก์ทำสำเนา
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { recordAdminAction } from '../audit.server';
import type { AllowedFileType } from '../../security/files';
import { randomFileName } from '../../security/files';
import { PRODUCT_STATUSES, PRODUCT_TYPES } from './schemas';
import type { AdminProductRecord, AdminProductRepository, ProductRef } from './service';

export const PRODUCT_IMAGE_BUCKET = 'product-images';

class AdminProductStoreError extends Error {
  constructor(where: string, error: unknown) {
    const e = (error ?? {}) as { code?: unknown; message?: unknown };
    super(`admin products ${where}: ${[e.code, e.message].filter((part) => typeof part === 'string').join(' ')}`);
    this.name = 'AdminProductStoreError';
  }
}

const RECORD_COLUMNS =
  'id, slug, name, tagline, description, price_satang, compare_at_satang, badge, cover_url, screenshots, ' +
  'youtube_id, features, includes, requirements, faq, type, bundle_items, status, sort_order, updated_at';

const REF_COLUMNS = 'id, slug, name, type, status, price_satang';

const textList = z.array(z.string()).catch([]);

const recordSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  tagline: z.string().nullable(),
  description: z.string().nullable(),
  price_satang: z.number().int(),
  compare_at_satang: z.number().int().nullable(),
  badge: z.string().nullable(),
  cover_url: z.string().nullable(),
  screenshots: textList,
  youtube_id: z.string().nullable(),
  features: textList,
  includes: textList,
  requirements: textList,
  faq: z.array(z.object({ q: z.string(), a: z.string() })).catch([]),
  type: z.enum(PRODUCT_TYPES),
  bundle_items: textList,
  status: z.enum(PRODUCT_STATUSES),
  sort_order: z.number().int(),
  updated_at: z.string(),
});

const refSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  type: z.enum(PRODUCT_TYPES),
  status: z.enum(PRODUCT_STATUSES),
  price_satang: z.number().int(),
});

const toRecord = (row: unknown): AdminProductRecord => recordSchema.parse(row);
const toRef = (row: unknown): ProductRef => refSchema.parse(row);

/** 23505 = ข้อมูลซ้ำกับ unique (slug) */
const isDuplicate = (error: { code?: string } | null) => error?.code === '23505';

export function createAdminProductRepository(supabase: SupabaseClient): AdminProductRepository {
  return {
    async getProduct(id) {
      const { data, error } = await supabase.from('products').select(RECORD_COLUMNS).eq('id', id).maybeSingle();
      if (error) throw new AdminProductStoreError('get', error);
      return data ? toRecord(data) : null;
    },

    async listProducts() {
      const { data, error } = await supabase
        .from('products')
        .select(RECORD_COLUMNS)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .limit(500);
      if (error) throw new AdminProductStoreError('list', error);
      return (data ?? []).map(toRecord);
    },

    async findBySlugs(slugs) {
      if (slugs.length === 0) return [];
      const { data, error } = await supabase.from('products').select(REF_COLUMNS).in('slug', [...slugs]);
      if (error) throw new AdminProductStoreError('find by slugs', error);
      return (data ?? []).map(toRef);
    },

    async findBundlesContaining(slug) {
      // bundle_items เป็น jsonb array ของ slug: contains = ตัวดำเนินการ @>
      // ต้องส่งเป็นข้อความ JSON (ถ้าส่ง array ไลบรารีจะแปลงเป็น array ของ Postgres {a} ซึ่ง jsonb ไม่รับ)
      // JSON.stringify ใส่เครื่องหมายคำพูด/escape ให้เอง และ slug ผ่าน regex a-z0-9- มาแล้ว
      const { data, error } = await supabase
        .from('products')
        .select(REF_COLUMNS)
        .eq('type', 'bundle')
        .contains('bundle_items', JSON.stringify([slug]));
      if (error) throw new AdminProductStoreError('find bundles', error);
      return (data ?? []).map(toRef);
    },

    async insertProduct(row) {
      const { data, error } = await supabase.from('products').insert(row).select('id, updated_at').single();
      if (isDuplicate(error)) return { ok: false, kind: 'duplicate_slug' };
      if (error) throw new AdminProductStoreError('insert', error);
      const parsed = z.object({ id: z.string(), updated_at: z.string() }).parse(data);
      return { ok: true, id: parsed.id, updatedAt: parsed.updated_at };
    },

    async updateProduct(id, expectedUpdatedAt, row) {
      const { data, error } = await supabase
        .from('products')
        .update(row)
        .eq('id', id)
        .eq('updated_at', expectedUpdatedAt)
        .select('updated_at');
      if (isDuplicate(error)) return { ok: false, kind: 'duplicate_slug' };
      if (error) throw new AdminProductStoreError('update', error);
      const first = (data ?? [])[0] as { updated_at?: unknown } | undefined;
      if (!first) return { ok: false, kind: 'stale' };
      return { ok: true, updatedAt: String(first.updated_at) };
    },

    async setSortOrder(id, expected, next) {
      const { data, error } = await supabase
        .from('products')
        .update({ sort_order: next })
        .eq('id', id)
        .eq('sort_order', expected)
        .select('id');
      if (error) throw new AdminProductStoreError('sort', error);
      return (data ?? []).length === 1;
    },

    async getSecret(productId) {
      const { data, error } = await supabase
        .from('product_secrets')
        .select('copy_url')
        .eq('product_id', productId)
        .maybeSingle();
      if (error) throw new AdminProductStoreError('get secret', error);
      const value = (data as { copy_url?: unknown } | null)?.copy_url;
      return typeof value === 'string' ? value : null;
    },

    async upsertSecret(productId, copyUrl) {
      const { error } = await supabase
        .from('product_secrets')
        .upsert({ product_id: productId, copy_url: copyUrl }, { onConflict: 'product_id' });
      if (error) throw new AdminProductStoreError('save secret', error);
    },

    audit(action, productId, detail) {
      return recordAdminAction(supabase, action, detail, { table: 'products', id: productId });
    },
  };
}

/* ---------------------------------------------------------------------------
 * รูปสินค้า
 * ------------------------------------------------------------------------- */

/**
 * อัปโหลดรูปที่ตรวจ magic bytes แล้ว เข้า bucket product-images (สาธารณะ: หน้าร้านเปิดรูปได้เลย)
 * ชื่อไฟล์สุ่มทั้งหมด (ไม่ใช้ชื่อไฟล์จากเครื่องแอดมิน) คืน path ใน bucket และที่อยู่ public
 */
export async function uploadProductImage(
  supabase: SupabaseClient,
  file: Blob,
  type: AllowedFileType,
): Promise<{ path: string; publicUrl: string }> {
  const path = `products/${randomFileName(type)}`;
  const { error } = await supabase.storage.from(PRODUCT_IMAGE_BUCKET).upload(path, file, {
    contentType: type,
    upsert: false,
    // ชื่อไฟล์สุ่มไม่ซ้ำ เนื้อไฟล์ไม่มีวันเปลี่ยน แคชได้นาน
    cacheControl: '31536000',
  });
  if (error) throw new AdminProductStoreError('upload image', error);
  const { data } = supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(path);
  return { path, publicUrl: data.publicUrl };
}
