/**
 * อ่านสินค้าและค่าตั้งค่าสาธารณะจาก Supabase (ใช้ในหน้าที่ prerender = false เท่านั้น)
 *
 * - ราคาในฐานข้อมูลเป็น "สตางค์" (จำนวนเต็ม) แปลงเป็นบาทตอนแสดงผลเท่านั้น
 *   ยอดเงินที่ใช้คิดเงินจริง (checkout) ต้องใช้ priceSatang ที่อ่านใหม่จากฐานข้อมูลฝั่งเซิร์ฟเวอร์เสมอ (กติกาข้อ 5)
 * - ทุกแถวที่อ่านมาตรวจรูปแบบด้วย zod อีกชั้น ถ้าข้อมูลผิดรูป แถวนั้นถูกข้าม (และบันทึก log)
 * - เรียกฐานข้อมูลไม่สำเร็จ → โยน ShopDataError (ข้อความภายใน ห้ามแสดงลูกค้า ดู loadShopData())
 * - ผลลัพธ์ถูกแคชในหน่วยความจำของ Worker สั้นๆ (ดู src/lib/cache.ts) ไม่ต้องเรียกฐานข้อมูลทุกครั้งที่มีคนเข้า
 */
import { z } from 'zod';
import { getPublicSupabase } from './supabase/public';
import { memoize } from './cache';

// ---------------------------------------------------------------------------
// รูปแบบข้อมูลจากตาราง (ตรงกับ supabase/migrations/*_core_schema.sql)
// ---------------------------------------------------------------------------
const textList = z.array(z.string());

const productRowSchema = z.object({
  id: z.string().uuid(),
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  name: z.string().min(1),
  tagline: z.string().nullable(),
  description: z.string().nullable(),
  price_satang: z.number().int().positive(),
  compare_at_satang: z.number().int().positive().nullable(),
  badge: z.string().nullable(),
  cover_url: z.string().nullable(),
  screenshots: textList,
  youtube_id: z.string().nullable(),
  features: textList,
  includes: textList,
  requirements: textList,
  faq: z.array(z.object({ q: z.string(), a: z.string() })),
  type: z.enum(['single', 'bundle']),
  bundle_items: textList,
  status: z.enum(['available', 'coming_soon']),
  sort_order: z.number().int(),
});

type ProductRow = z.infer<typeof productRowSchema>;

/** คอลัมน์ที่หน้าร้านใช้ (ระบุชื่อชัดๆ ไม่ใช้ select *) */
const PRODUCT_COLUMNS =
  'id, slug, name, tagline, description, price_satang, compare_at_satang, badge, cover_url, ' +
  'screenshots, youtube_id, features, includes, requirements, faq, type, bundle_items, status, sort_order';

// ---------------------------------------------------------------------------
// Product: ข้อมูลที่หน้าเว็บใช้
// ---------------------------------------------------------------------------
export type ProductStatus = 'available' | 'coming_soon';
export type ProductType = 'single' | 'bundle';

export interface Product {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  /** ราคาจริงเป็นสตางค์ ใช้คิดเงิน */
  priceSatang: number;
  /** ราคาเป็นบาท ใช้แสดงผลเท่านั้น */
  priceBaht: number;
  compareAtSatang: number | null;
  compareAtBaht: number | null;
  badge: string | null;
  /** รูปปก ถ้ายังไม่มีในฐานข้อมูลจะเป็นรูป placeholder */
  coverUrl: string;
  /** true = ยังใช้รูป placeholder อยู่ */
  coverIsPlaceholder: boolean;
  screenshots: string[];
  youtubeId: string | null;
  features: string[];
  includes: string[];
  requirements: string[];
  faq: { q: string; a: string }[];
  type: ProductType;
  /** slug ของสินค้าในชุด (เฉพาะ type = bundle) */
  bundleItems: string[];
  status: ProductStatus;
  /** สั่งซื้อได้หรือยัง (status = available) */
  purchasable: boolean;
  sortOrder: number;
}

/**
 * รูปปก placeholder โทนเข้ม
 * TODO (งานที่ 14): อัปโหลดรูปจริงผ่านหลังบ้าน แล้วรูปจะมาจาก cover_url แทน
 */
export const PLACEHOLDER_COVER = '/images/products/placeholder.svg';
export const PLACEHOLDER_COVER_BUNDLE = '/images/products/placeholder-bundle.svg';

/** แปลงสตางค์เป็นบาท (19900 → 199) */
export function satangToBaht(satang: number): number {
  return Math.round(satang) / 100;
}

/** แสดงราคาเป็นข้อความ เช่น "฿199" หรือ "฿1,299.50" */
export function formatBaht(baht: number): string {
  return `฿${new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 }).format(baht)}`;
}

function toProduct(row: ProductRow): Product {
  const coverIsPlaceholder = !row.cover_url;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline,
    description: row.description,
    priceSatang: row.price_satang,
    priceBaht: satangToBaht(row.price_satang),
    compareAtSatang: row.compare_at_satang,
    compareAtBaht: row.compare_at_satang === null ? null : satangToBaht(row.compare_at_satang),
    badge: row.badge,
    coverUrl:
      row.cover_url ?? (row.type === 'bundle' ? PLACEHOLDER_COVER_BUNDLE : PLACEHOLDER_COVER),
    coverIsPlaceholder,
    screenshots: row.screenshots,
    youtubeId: row.youtube_id,
    features: row.features,
    includes: row.includes,
    requirements: row.requirements,
    faq: row.faq,
    type: row.type,
    bundleItems: row.bundle_items,
    status: row.status,
    purchasable: row.status === 'available',
    sortOrder: row.sort_order,
  };
}

// ---------------------------------------------------------------------------
// Error
// ---------------------------------------------------------------------------

/** เรียกฐานข้อมูลไม่สำเร็จ ข้อความใน error ใช้ใน log ฝั่งเซิร์ฟเวอร์เท่านั้น */
export class ShopDataError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ShopDataError';
  }
}

function describeCause(error: unknown): string {
  if (error && typeof error === 'object') {
    const e = error as { code?: unknown; message?: unknown };
    return [e.code, e.message].filter((part) => typeof part === 'string' && part).join(' ');
  }
  return String(error);
}

// ---------------------------------------------------------------------------
// อ่านสินค้า
// ---------------------------------------------------------------------------

/** แคชผลในหน่วยความจำ 60 วินาที (ให้ราคาที่แก้ในหลังบ้านขึ้นเร็ว) */
const PRODUCTS_TTL_MS = 60_000;

const loadAllProducts = memoize(PRODUCTS_TTL_MS, async (): Promise<Product[]> => {
  const { data, error } = await getPublicSupabase()
    .from('products')
    .select(PRODUCT_COLUMNS)
    // RLS กรอง draft ให้อยู่แล้ว กรองซ้ำเผื่อวันหนึ่งใช้ client ที่มีสิทธิ์มากกว่า
    .in('status', ['available', 'coming_soon'])
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });

  if (error) throw new ShopDataError(`products: ${describeCause(error)}`, { cause: error });

  const products: Product[] = [];
  for (const raw of data ?? []) {
    const parsed = productRowSchema.safeParse(raw);
    if (parsed.success) {
      products.push(toProduct(parsed.data));
    } else {
      const slug = (raw as { slug?: unknown }).slug;
      console.error('[products] skipped invalid row', typeof slug === 'string' ? slug : '(no slug)',
        parsed.error.issues.map((issue) => issue.path.join('.')).join(', '));
    }
  }
  return products;
});

/** สินค้าทั้งหมดที่แสดงบนหน้าร้าน (available + coming_soon) เรียงตาม sort_order */
export async function getProducts(): Promise<Product[]> {
  return loadAllProducts();
}

const slugSchema = z.string().trim().toLowerCase().max(80).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

/**
 * สินค้าตาม slug (มาจาก URL = ข้อมูลจากผู้ใช้ ตรวจด้วย zod ก่อน กติกาข้อ 4)
 * คืน null ถ้า slug ผิดรูปหรือไม่มีสินค้านี้ → หน้าเว็บควรตอบ 404
 */
export async function getProductBySlug(slug: unknown): Promise<Product | null> {
  const parsed = slugSchema.safeParse(slug);
  if (!parsed.success) return null;
  const products = await loadAllProducts();
  return products.find((product) => product.slug === parsed.data) ?? null;
}

// ---------------------------------------------------------------------------
// ชุดรวม
// ---------------------------------------------------------------------------
export interface BundleSummary {
  bundle: Product;
  /** สินค้าในชุดตามลำดับใน bundle_items */
  items: Product[];
  /** ราคารวมถ้าซื้อแยกทีละชิ้น (สตางค์ / บาท) */
  separateTotalSatang: number;
  separateTotalBaht: number;
  /** ส่วนที่ประหยัดเมื่อซื้อชุด (0 ถ้าไม่ได้ถูกกว่า) */
  savingsSatang: number;
  savingsBaht: number;
  /** ประหยัดกี่เปอร์เซ็นต์ (ปัดลง) */
  savingsPercent: number;
}

/**
 * สรุปราคาชุดรวม: ราคารวมถ้าซื้อแยก และส่วนที่ประหยัด คิดจากราคาจริงในฐานข้อมูลเท่านั้น (กติกาข้อ 13)
 * คืน null ถ้าไม่มีชุดนี้ หรือสินค้าในชุดหายไปบางชิ้น (ตัวเลขจะไม่ครบ จึงไม่แสดงดีกว่าแสดงผิด)
 *
 * @param options.slug slug ของชุด ไม่ใส่ = ชุดแรกตาม sort_order
 * @param options.products รายการจาก getProducts() ที่โหลดไว้แล้วในคำขอเดียวกัน (ไม่ต้องโหลดซ้ำ)
 */
export async function getBundleSummary(
  options: { slug?: string; products?: Product[] } = {},
): Promise<BundleSummary | null> {
  const bundleSlug = options.slug;
  const products = options.products ?? (await loadAllProducts());
  const bundle = bundleSlug
    ? products.find((product) => product.slug === bundleSlug && product.type === 'bundle')
    : products.find((product) => product.type === 'bundle');
  if (!bundle) return null;

  const items: Product[] = [];
  for (const slug of bundle.bundleItems) {
    const item = products.find((product) => product.slug === slug && product.type === 'single');
    if (!item) {
      console.error('[products] bundle item missing or not public', bundle.slug, slug);
      return null;
    }
    items.push(item);
  }

  const separateTotalSatang = items.reduce((sum, item) => sum + item.priceSatang, 0);
  const savingsSatang = Math.max(0, separateTotalSatang - bundle.priceSatang);
  return {
    bundle,
    items,
    separateTotalSatang,
    separateTotalBaht: satangToBaht(separateTotalSatang),
    savingsSatang,
    savingsBaht: satangToBaht(savingsSatang),
    savingsPercent:
      separateTotalSatang > 0 ? Math.floor((savingsSatang / separateTotalSatang) * 100) : 0,
  };
}

// ---------------------------------------------------------------------------
// ค่าตั้งค่าสาธารณะ
// ---------------------------------------------------------------------------
export interface PublicSettings {
  /** เปิดรับออร์เดอร์อยู่หรือไม่ */
  shopOpen: boolean;
  /** ข้อความประกาศ ว่าง = ไม่แสดง */
  announcement: string | null;
  /** ระยะเวลาส่งลิงก์หลังยืนยันการโอน เช่น "24 ชั่วโมง" */
  deliveryPromise: string | null;
}

const publicSettingsSchema = z.object({
  shop_open: z.boolean().catch(false),
  announcement: z.string().max(300).catch(''),
  delivery_promise: z.string().max(100).catch(''),
});

const loadPublicSettings = memoize(PRODUCTS_TTL_MS, async (): Promise<PublicSettings> => {
  const { data, error } = await getPublicSupabase()
    .from('settings')
    .select('key, value')
    .eq('is_public', true)
    .in('key', ['shop_open', 'announcement', 'delivery_promise']);

  if (error) throw new ShopDataError(`settings: ${describeCause(error)}`, { cause: error });

  const map: Record<string, unknown> = {};
  for (const row of data ?? []) map[row.key as string] = row.value;
  // ไม่พบค่า shop_open = ถือว่าปิดรับออร์เดอร์ไว้ก่อน (ปลอดภัยกว่า)
  const parsed = publicSettingsSchema.parse({
    shop_open: map.shop_open,
    announcement: map.announcement,
    delivery_promise: map.delivery_promise,
  });

  return {
    shopOpen: parsed.shop_open,
    announcement: parsed.announcement.trim() || null,
    deliveryPromise: parsed.delivery_promise.trim() || null,
  };
});

/** shop_open, announcement, delivery_promise */
export async function getPublicSettings(): Promise<PublicSettings> {
  return loadPublicSettings();
}

// ---------------------------------------------------------------------------
// ใช้ในหน้าเว็บ: โหลดข้อมูล ถ้าพังให้คืน null (หน้าเว็บแสดงหน้าปิดปรับปรุงแทน)
// ---------------------------------------------------------------------------

/**
 * เรียก loader แล้วดักทุก error: บันทึก log ฝั่งเซิร์ฟเวอร์ แล้วคืน null
 * ห้ามส่งรายละเอียด error ไปหน้าเว็บ (กติกาข้อ 10)
 *
 * ตัวอย่างในหน้า .astro:
 *   const data = await loadShopData('styleguide', () => getProducts());
 *   if (data === null) return Astro.rewrite('/maintenance');
 */
export async function loadShopData<T>(where: string, loader: () => Promise<T>): Promise<T | null> {
  try {
    return await loader();
  } catch (error) {
    // ตัดให้สั้น เผื่อปลายทางตอบกลับมาเป็นหน้า HTML ยาวๆ (เช่น ตอนโปรเจกต์ Supabase ถูกหยุด)
    const detail = error instanceof Error ? error.message : describeCause(error);
    console.error(`[shop-data] ${where}:`, detail.replace(/\s+/g, ' ').slice(0, 300));
    return null;
  }
}
