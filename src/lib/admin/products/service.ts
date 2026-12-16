/**
 * งานจัดการสินค้าในหลังบ้าน (โค้ดล้วน ไม่ผูกกับ Supabase ทดสอบได้ใน tests/admin/products.test.ts)
 *
 * - บันทึกสินค้า: ตรวจสินค้าในชุดกับฐานข้อมูล, กันเปลี่ยน slug ของสินค้าที่อยู่ในชุดรวม,
 *   กันบันทึกทับงานที่แก้จากอีกเครื่อง (เทียบ updated_at), บันทึก audit_log แบบค่าเก่า → ค่าใหม่
 * - เรียงลำดับ: สลับ sort_order กับสินค้าข้างเคียง
 * - ลิงก์ทำสำเนา (ลับ): บันทึกใน product_secrets และ audit_log เก็บแค่ว่า "มีการเปลี่ยน"
 *
 * แก้ราคา/ชื่อสินค้า ไม่กระทบออร์เดอร์เก่า: ออร์เดอร์เก็บ product_name_snapshot และ amount_satang ของตัวเอง
 * ตั้งแต่ตอนสั่ง (src/lib/orders/service.ts) หน้าหลังบ้านออร์เดอร์ก็แสดงจากสองคอลัมน์นั้น
 */
import { buildChanges, type JsonValue } from '../audit-diff';
import type { AdminProductStatus, AdminProductType, ProductFormInput } from './schemas';

/** แถวในตาราง products ที่หลังบ้านอ่าน/เขียน */
export interface AdminProductRecord {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  price_satang: number;
  compare_at_satang: number | null;
  badge: string | null;
  cover_url: string | null;
  screenshots: string[];
  youtube_id: string | null;
  features: string[];
  includes: string[];
  requirements: string[];
  faq: { q: string; a: string }[];
  type: AdminProductType;
  bundle_items: string[];
  status: AdminProductStatus;
  sort_order: number;
  updated_at: string;
}

/** คอลัมน์ที่ฟอร์มแก้ได้ (ไม่รวม id, sort_order, updated_at) */
export type ProductWritable = Omit<AdminProductRecord, 'id' | 'sort_order' | 'updated_at'>;

export interface ProductRef {
  id: string;
  slug: string;
  name: string;
  type: AdminProductType;
  status: AdminProductStatus;
  price_satang: number;
}

export type InsertOutcome = { ok: true; id: string; updatedAt: string } | { ok: false; kind: 'duplicate_slug' };
export type UpdateOutcome =
  | { ok: true; updatedAt: string }
  | { ok: false; kind: 'stale' }
  | { ok: false; kind: 'duplicate_slug' };

/**
 * สิ่งที่ต้องทำกับฐานข้อมูล (ของจริงใช้ session ของแอดมิน + RLS อยู่ใน repository.server.ts ของปลอมอยู่ในเทสต์)
 * ทุกฟังก์ชันโยน error ได้เมื่อระบบล่ม ผู้เรียกต้องตอบข้อความกลางๆ (กติกาข้อ 10)
 */
export interface AdminProductRepository {
  getProduct(id: string): Promise<AdminProductRecord | null>;
  /** ทุกสินค้า (รวม draft) เรียงตาม sort_order แล้วชื่อ (ลำดับเดียวกับหน้าร้าน) */
  listProducts(): Promise<AdminProductRecord[]>;
  findBySlugs(slugs: readonly string[]): Promise<ProductRef[]>;
  /** ชุดรวมที่มี slug นี้อยู่ในรายการ */
  findBundlesContaining(slug: string): Promise<ProductRef[]>;
  insertProduct(row: ProductWritable & { sort_order: number }): Promise<InsertOutcome>;
  /** UPDATE ... WHERE id = id AND updated_at = expectedUpdatedAt */
  updateProduct(id: string, expectedUpdatedAt: string, row: ProductWritable): Promise<UpdateOutcome>;
  /** UPDATE ... SET sort_order = next WHERE id = id AND sort_order = expected (false = ไม่มีแถวถูกแก้) */
  setSortOrder(id: string, expected: number, next: number): Promise<boolean>;
  /** ลิงก์ทำสำเนา (null = ยังไม่มี) ห้าม log ค่านี้ */
  getSecret(productId: string): Promise<string | null>;
  upsertSecret(productId: string, copyUrl: string): Promise<void>;
  audit(action: string, productId: string, detail: Record<string, JsonValue>): Promise<void>;
}

/* ---------------------------------------------------------------------------
 * ฟอร์ม → แถว
 * ------------------------------------------------------------------------- */

export function toWritable(input: ProductFormInput): ProductWritable {
  return {
    slug: input.slug,
    name: input.name,
    tagline: input.tagline,
    description: input.description,
    price_satang: input.price,
    compare_at_satang: input.compare_at,
    badge: input.badge,
    cover_url: input.cover_url,
    screenshots: input.screenshots,
    youtube_id: input.youtube,
    features: input.features,
    includes: input.includes,
    requirements: input.requirements,
    faq: input.faq,
    type: input.type,
    bundle_items: input.bundle_items,
    status: input.status,
  };
}

function writableOf(record: AdminProductRecord): ProductWritable {
  const { id: _id, sort_order: _sort, updated_at: _updated, ...rest } = record;
  return rest;
}

/** ลำดับถัดไปของสินค้าใหม่ (ต่อท้ายสุด) */
export function nextSortOrder(existing: readonly { sort_order: number }[]): number {
  const max = existing.reduce((m, p) => Math.max(m, p.sort_order), 0);
  return Math.min(100_000, max + 10);
}

/* ---------------------------------------------------------------------------
 * บันทึกสินค้า
 * ------------------------------------------------------------------------- */

export type SaveProductResult =
  | { ok: true; id: string; changed: boolean; auditFailed: boolean }
  | { ok: false; kind: 'not_found' }
  /** มีคนบันทึกสินค้านี้จากอีกเครื่องหลังจากเปิดฟอร์ม */
  | { ok: false; kind: 'stale' }
  | { ok: false; kind: 'duplicate_slug' }
  /** สินค้าในชุดไม่ถูกต้อง (ไม่มี / เป็นชุดรวม / เป็นตัวเอง) */
  | { ok: false; kind: 'invalid_bundle'; message: string }
  /** สินค้านี้อยู่ในชุดรวม เปลี่ยน slug หรือเปลี่ยนเป็นชุดรวมไม่ได้ */
  | { ok: false; kind: 'used_in_bundle'; bundles: string[]; reason: 'slug' | 'type' };

export async function saveProduct(
  repo: AdminProductRepository,
  input: ProductFormInput,
  target: { id: string } | null,
): Promise<SaveProductResult> {
  const row = toWritable(input);
  const existing = target ? await repo.getProduct(target.id) : null;
  if (target && !existing) return { ok: false, kind: 'not_found' };

  // 1) สินค้าในชุด: ต้องมีจริง เป็นสินค้าชิ้นเดียว และไม่ใช่ตัวเอง
  if (row.type === 'bundle') {
    const found = await repo.findBySlugs(row.bundle_items);
    for (const slug of row.bundle_items) {
      const item = found.find((p) => p.slug === slug);
      if (!item) return { ok: false, kind: 'invalid_bundle', message: `ไม่พบสินค้า "${slug}" กรุณารีเฟรชหน้าแล้วเลือกใหม่` };
      if (item.type !== 'single') {
        return { ok: false, kind: 'invalid_bundle', message: `"${item.name}" เป็นชุดรวม ใส่ชุดรวมซ้อนในชุดรวมไม่ได้` };
      }
      if (existing && item.id === existing.id) {
        return { ok: false, kind: 'invalid_bundle', message: 'ชุดรวมใส่ตัวเองเป็นสินค้าในชุดไม่ได้' };
      }
    }
  }

  // 2) สินค้าที่อยู่ในชุดรวม: ห้ามเปลี่ยน slug (ชุดรวมอ้างด้วย slug) และห้ามกลายเป็นชุดรวม
  if (existing && existing.type === 'single' && (row.slug !== existing.slug || row.type === 'bundle')) {
    const bundles = (await repo.findBundlesContaining(existing.slug)).filter((b) => b.id !== existing.id);
    if (bundles.length > 0) {
      return {
        ok: false,
        kind: 'used_in_bundle',
        bundles: bundles.map((b) => b.name),
        reason: row.slug !== existing.slug ? 'slug' : 'type',
      };
    }
  }

  // 3) บันทึก
  if (!existing) {
    const all = await repo.listProducts();
    const inserted = await repo.insertProduct({ ...row, sort_order: nextSortOrder(all) });
    if (!inserted.ok) return { ok: false, kind: 'duplicate_slug' };
    const auditFailed = !(await tryAudit(repo, 'admin.product.create', inserted.id, {
      slug: row.slug,
      changes: buildChanges(null, row as unknown as Record<string, unknown>),
    }));
    return { ok: true, id: inserted.id, changed: true, auditFailed };
  }

  const changes = buildChanges(
    writableOf(existing) as unknown as Record<string, unknown>,
    row as unknown as Record<string, unknown>,
  );
  if (Object.keys(changes).length === 0) return { ok: true, id: existing.id, changed: false, auditFailed: false };

  // updated_at ตอนเปิดฟอร์มต้องตรงกับในฐานข้อมูล (ไม่ตรง = มีคนบันทึกจากที่อื่นไปก่อน)
  if (input.updated_at && !sameInstant(input.updated_at, existing.updated_at)) return { ok: false, kind: 'stale' };

  // อัปเดตแบบมีเงื่อนไข updated_at = ค่าที่เพิ่งอ่าน กันจังหวะที่สองเครื่องกดบันทึกพร้อมกัน
  const updated = await repo.updateProduct(existing.id, existing.updated_at, row);
  if (!updated.ok) return { ok: false, kind: updated.kind };

  const auditFailed = !(await tryAudit(repo, 'admin.product.update', existing.id, { slug: row.slug, changes }));
  return { ok: true, id: existing.id, changed: true, auditFailed };
}

/** เทียบเวลา 2 ค่า (รูปแบบข้อความอาจต่างกัน เช่น +00:00 กับ Z) */
function sameInstant(a: string, b: string): boolean {
  // Postgres เก็บละเอียดระดับไมโครวินาที แต่ Date ละเอียดแค่มิลลิวินาที จึงเทียบข้อความก่อน
  if (a === b) return true;
  const micro = (v: string) => {
    const m = /^(.+?T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/.exec(v);
    if (!m) return null;
    const base = Date.parse(`${m[1]}${m[3] === 'Z' ? 'Z' : m[3]}`);
    return Number.isNaN(base) ? null : `${base}.${(m[2] ?? '').padEnd(6, '0').slice(0, 6)}`;
  };
  const ma = micro(a);
  return ma !== null && ma === micro(b);
}

export function saveErrorMessage(result: Exclude<SaveProductResult, { ok: true }>): {
  message: string;
  field?: string;
} {
  switch (result.kind) {
    case 'not_found':
      return { message: 'ไม่พบสินค้านี้ อาจถูกลบไปแล้ว' };
    case 'stale':
      return {
        message:
          'สินค้านี้ถูกแก้จากอีกหน้าต่าง/อีกเครื่องหลังจากคุณเปิดฟอร์ม กรุณาคัดลอกส่วนที่แก้เก็บไว้ แล้วรีเฟรชหน้าก่อนบันทึกใหม่',
      };
    case 'duplicate_slug':
      return { message: 'ชื่อในลิงก์ (slug) นี้มีสินค้าอื่นใช้แล้ว กรุณาเปลี่ยนใหม่', field: 'slug' };
    case 'invalid_bundle':
      return { message: result.message, field: 'bundle_items' };
    case 'used_in_bundle': {
      const names = result.bundles.map((n) => `"${n}"`).join(', ');
      return result.reason === 'slug'
        ? { message: `เปลี่ยนชื่อในลิงก์ไม่ได้ เพราะสินค้านี้อยู่ในชุดรวม ${names} ให้เอาออกจากชุดรวมก่อน`, field: 'slug' }
        : { message: `เปลี่ยนเป็นชุดรวมไม่ได้ เพราะสินค้านี้อยู่ในชุดรวม ${names}`, field: 'type' };
    }
  }
}

/* ---------------------------------------------------------------------------
 * เรียงลำดับ
 * ------------------------------------------------------------------------- */

export interface SortUpdate {
  id: string;
  from: number;
  to: number;
}

/**
 * วางแผนเลื่อนสินค้า id ขึ้น/ลง 1 ตำแหน่ง
 * - ปกติ: สลับค่า sort_order กับสินค้าข้างเคียง (แก้ 2 แถว)
 * - ถ้ามี sort_order ซ้ำกันในรายการ: จัดเลขใหม่ทั้งหมด 10, 20, 30, … ตามลำดับใหม่ (แก้เฉพาะแถวที่ค่าเปลี่ยน)
 * คืน [] ถ้าเลื่อนไม่ได้ (อยู่บนสุด/ล่างสุดแล้ว หรือไม่พบ)
 */
export function planMove(
  list: readonly { id: string; sort_order: number }[],
  id: string,
  direction: 'up' | 'down',
): SortUpdate[] {
  const index = list.findIndex((p) => p.id === id);
  const other = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || other < 0 || other >= list.length) return [];

  const strictlyIncreasing = list.every((p, i) => i === 0 || p.sort_order > list[i - 1].sort_order);
  if (strictlyIncreasing) {
    const a = list[index];
    const b = list[other];
    return [
      { id: a.id, from: a.sort_order, to: b.sort_order },
      { id: b.id, from: b.sort_order, to: a.sort_order },
    ];
  }

  const reordered = [...list];
  [reordered[index], reordered[other]] = [reordered[other], reordered[index]];
  return reordered
    .map((p, i) => ({ id: p.id, from: p.sort_order, to: (i + 1) * 10 }))
    .filter((u) => u.from !== u.to);
}

export type MoveResult =
  | { ok: true; moved: boolean; auditFailed: boolean }
  | { ok: false; kind: 'not_found' }
  /** ระหว่างเลื่อน มีคนเลื่อนจากอีกเครื่อง */
  | { ok: false; kind: 'stale' };

export async function moveProduct(
  repo: AdminProductRepository,
  id: string,
  direction: 'up' | 'down',
): Promise<MoveResult> {
  const list = await repo.listProducts();
  const index = list.findIndex((p) => p.id === id);
  if (index < 0) return { ok: false, kind: 'not_found' };
  const updates = planMove(list, id, direction);
  if (updates.length === 0) return { ok: true, moved: false, auditFailed: false };

  for (const update of updates) {
    if (!(await repo.setSortOrder(update.id, update.from, update.to))) return { ok: false, kind: 'stale' };
  }
  const auditFailed = !(await tryAudit(repo, 'admin.product.move', id, {
    slug: list[index].slug,
    direction,
    position: { old: index + 1, new: direction === 'up' ? index : index + 2 },
    sort_order: updates.map((u) => ({ id: u.id, old: u.from, new: u.to })),
  }));
  return { ok: true, moved: true, auditFailed };
}

/* ---------------------------------------------------------------------------
 * ลิงก์ทำสำเนา (ลับ)
 * ------------------------------------------------------------------------- */

/**
 * แสดงลิงก์แบบซ่อนบางส่วน เช่น https://docs.google.com/spreadsheets/d/1AbC••••••XyZ9/copy
 * (เห็นพอให้รู้ว่าเป็นไฟล์ไหน แต่เอาไปใช้ต่อไม่ได้)
 */
export function maskCopyUrl(url: string): string {
  const match = /^(https:\/\/docs\.google\.com\/spreadsheets\/d\/)([^/?#]+)(.*)$/.exec(url);
  if (match) {
    const [, prefix, id, rest] = match;
    const shown = id.length > 10 ? `${id.slice(0, 4)}••••••${id.slice(-4)}` : '••••••';
    const tail = rest.length > 30 ? `${rest.slice(0, 30)}…` : rest;
    return `${prefix}${shown}${tail}`;
  }
  return url.length > 40 ? `${url.slice(0, 37)}••••••` : '••••••';
}

export type SaveSecretResult =
  | { ok: true; changed: boolean; auditFailed: boolean }
  | { ok: false; kind: 'not_found' };

export async function saveProductSecret(
  repo: AdminProductRepository,
  productId: string,
  copyUrl: string,
): Promise<SaveSecretResult> {
  const product = await repo.getProduct(productId);
  if (!product) return { ok: false, kind: 'not_found' };
  const previous = await repo.getSecret(productId);
  if (previous === copyUrl) return { ok: true, changed: false, auditFailed: false };
  await repo.upsertSecret(productId, copyUrl);
  // ห้ามเก็บลิงก์ใน log: บันทึกแค่ว่ามีการเปลี่ยน
  const auditFailed = !(await tryAudit(repo, 'admin.product.secret', productId, {
    slug: product.slug,
    changes: { copy_url: { changed: true } },
    had_previous: previous !== null,
  }));
  return { ok: true, changed: true, auditFailed };
}

/* ---------------------------------------------------------------------------
 * ชุดรวม: ประหยัดเท่าไร
 * ------------------------------------------------------------------------- */

export function bundleSavings(bundlePriceSatang: number, itemPrices: readonly number[]) {
  const separate = itemPrices.reduce((sum, price) => sum + price, 0);
  const savings = Math.max(0, separate - bundlePriceSatang);
  return {
    separateSatang: separate,
    savingsSatang: savings,
    savingsPercent: separate > 0 ? Math.floor((savings / separate) * 100) : 0,
    /** ชุดแพงกว่าซื้อแยก (ควรเตือน) */
    moreExpensive: separate > 0 && bundlePriceSatang > separate,
  };
}

/* ------------------------------------------------------------------------- */

/** บันทึก audit_log ลองใหม่ 1 ครั้งถ้าล้มเหลว (ข้อมูลบันทึกไปแล้ว จึงไม่ย้อนกลับ แต่แจ้งแอดมิน) */
async function tryAudit(
  repo: AdminProductRepository,
  action: string,
  productId: string,
  detail: Record<string, JsonValue>,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await repo.audit(action, productId, detail);
      return true;
    } catch (error) {
      console.error(`[admin/products] audit ${action} failed:`, error instanceof Error ? error.message : error);
    }
  }
  return false;
}
