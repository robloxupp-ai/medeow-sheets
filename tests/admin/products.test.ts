import { describe, expect, it } from 'vitest';
import {
  bahtTextToSatang,
  createProductFormSchema,
  isAllowedImageUrl,
  parseYoutubeId,
  productImageBase,
  satangToBahtText,
  secretFormSchema,
} from '../../src/lib/admin/products/schemas';
import {
  bundleSavings,
  maskCopyUrl,
  moveProduct,
  planMove,
  saveProduct,
  saveProductSecret,
  type AdminProductRecord,
  type AdminProductRepository,
  type ProductWritable,
} from '../../src/lib/admin/products/service';
import { buildChanges, jsonBytes, type JsonValue } from '../../src/lib/admin/audit-diff';
import { fieldErrorsByPath } from '../../src/lib/admin/form-fields';
import { buildContentSecurityPolicy } from '../../src/lib/security-headers';

const SUPABASE = 'https://abcdefgh.supabase.co';
const BASE = productImageBase(SUPABASE)!;
const IMG = `${BASE}products/2026/12/3f1c2b7e-1111-4222-8333-944445555666.jpg`;
const schema = createProductFormSchema(BASE);

/** ฟอร์มขั้นต่ำที่ผ่าน */
function form(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { slug: 'weekly-report', name: 'รายงานประจำสัปดาห์', price: '199', type: 'single', status: 'draft', confirm: 'yes', ...extra };
}

/* ------------------------------------------------------------------------- */

describe('ราคา บาท ↔ สตางค์', () => {
  it.each([
    ['199', 19900],
    ['199.5', 19950],
    ['49.99', 4999],
    ['1,299', 129900],
    ['฿ 1,299.50', 129950],
    ['0.01', 1],
    ['199 บาท', 19900],
  ])('%s → %i สตางค์', (input, expected) => {
    expect(bahtTextToSatang(input)).toBe(expected);
  });

  it.each(['', 'abc', '-5', '1.234', '1e3', '12.3.4', '0x10'])('ปฏิเสธ "%s"', (input) => {
    expect(bahtTextToSatang(input)).toBeNull();
  });

  it('0.1 + 0.2 ไม่เพี้ยน (ไม่ผ่านเลขทศนิยม)', () => {
    expect(bahtTextToSatang('0.30')).toBe(30);
    expect(bahtTextToSatang('19.99')).toBe(1999);
  });

  it('แปลงกลับเป็นข้อความในช่องกรอก', () => {
    expect(satangToBahtText(19900)).toBe('199');
    expect(satangToBahtText(129950)).toBe('1299.50');
    expect(satangToBahtText(4999)).toBe('49.99');
  });
});

describe('YouTube', () => {
  it.each([
    ['dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10', 'dQw4w9WgXcQ'],
    ['https://youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('%s', (input, expected) => expect(parseYoutubeId(input)).toBe(expected));

  it.each(['https://evil.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)', 'short', 'https://youtu.be/'])(
    'ปฏิเสธ %s',
    (input) => expect(parseYoutubeId(input)).toBeNull(),
  );
});

describe('ที่อยู่รูป', () => {
  it('รับรูปใน bucket product-images ของร้าน และ /images/ ในเว็บ', () => {
    expect(isAllowedImageUrl(IMG, BASE)).toBe(true);
    expect(isAllowedImageUrl('/images/products/placeholder.svg', BASE)).toBe(true);
  });
  it.each([
    'https://evil.com/a.jpg',
    `${SUPABASE}/storage/v1/object/public/slips/a.jpg`,
    `${BASE}../slips/a.jpg`,
    `${BASE}a.svg`,
    'javascript:alert(1)',
    '//evil.com/a.jpg',
    'data:image/png;base64,AAAA',
  ])('ปฏิเสธ %s', (url) => expect(isAllowedImageUrl(url, BASE)).toBe(false));

  it('CSP img-src มีโดเมน Supabase (ที่อยู่ของ bucket product-images)', () => {
    const csp = buildContentSecurityPolicy(SUPABASE);
    const imgSrc = csp.split(';').find((part) => part.trim().startsWith('img-src')) ?? '';
    expect(imgSrc).toContain(new URL(BASE).origin);
  });
});

/* ------------------------------------------------------------------------- */

describe('schema ฟอร์มสินค้า', () => {
  it('ฟอร์มขั้นต่ำผ่าน และแปลงราคาเป็นสตางค์', () => {
    const r = schema.safeParse(form({ compare_at: '' }));
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.price).toBe(19900);
    expect(r.data.compare_at).toBeNull();
    expect(r.data.tagline).toBeNull();
    expect(r.data.features).toEqual([]);
    expect(r.data.bundle_items).toEqual([]);
  });

  it('รวมช่องรายการ features.N / faq.N.q เป็น array ตามลำดับเลข และตัดแถวว่าง', () => {
    const r = schema.safeParse(
      form({
        'features.1': 'ข้อสอง',
        'features.0': '  ข้อหนึ่ง  ',
        'features.2': '   ',
        'faq.0.q': 'ใช้กับ Excel ได้ไหม',
        'faq.0.a': 'ใช้ได้กับ Google Sheets',
        'faq.1.q': '',
        'faq.1.a': '',
        'screenshots.0': IMG,
        youtube: 'https://youtu.be/dQw4w9WgXcQ',
        cover_url: IMG,
      }),
    );
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.features).toEqual(['ข้อหนึ่ง', 'ข้อสอง']);
    expect(r.data.faq).toEqual([{ q: 'ใช้กับ Excel ได้ไหม', a: 'ใช้ได้กับ Google Sheets' }]);
    expect(r.data.screenshots).toEqual([IMG]);
    expect(r.data.youtube).toBe('dQw4w9WgXcQ');
    expect(r.data.cover_url).toBe(IMG);
  });

  it('error ของแถวในรายการชี้ชื่อช่องตรงตัว (features.1, faq.0.a)', () => {
    const r = schema.safeParse(
      form({ 'features.0': 'โอเค', 'features.1': 'ก'.repeat(301), 'faq.0.q': 'คำถาม', 'faq.0.a': '' }),
    );
    expect(r.success).toBe(false);
    if (r.success) return;
    const errors = fieldErrorsByPath(r.error);
    expect(errors['features.1']).toContain('300');
    expect(errors['faq.0.a']).toBe('กรุณากรอกคำตอบ');
  });

  it('จำนวนข้อเกิน = error ที่ชื่อรายการ', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 21; i += 1) many[`requirements.${i}`] = `ข้อ ${i}`;
    const r = schema.safeParse(form(many));
    expect(r.success).toBe(false);
    if (!r.success) expect(fieldErrorsByPath(r.error).requirements).toContain('20');
  });

  it('ราคาก่อนลดต้องมากกว่าราคาขาย', () => {
    const r = schema.safeParse(form({ compare_at: '199' }));
    expect(r.success).toBe(false);
    if (!r.success) expect(fieldErrorsByPath(r.error).compare_at).toBeDefined();
    expect(schema.safeParse(form({ compare_at: '299' })).success).toBe(true);
  });

  it.each([
    [{ price: '' }, 'price'],
    [{ price: '0' }, 'price'],
    [{ price: '100001' }, 'price'],
    [{ price: '19.999' }, 'price'],
    [{ slug: 'Weekly Report' }, 'slug'],
    [{ slug: 'รายงาน' }, 'slug'],
    [{ name: '' }, 'name'],
    [{ status: 'deleted' }, 'status'],
    [{ type: 'other' }, 'type'],
    [{ cover_url: 'https://evil.com/a.jpg' }, 'cover_url'],
    [{ 'screenshots.0': 'javascript:alert(1)' }, 'screenshots.0'],
    [{ youtube: 'https://evil.com/x' }, 'youtube'],
    [{ confirm: '' }, 'confirm'],
    [{ updated_at: 'yesterday' }, 'updated_at'],
    [{ name: { $ne: '' } }, 'name'],
  ])('ปฏิเสธ %j', (extra, field) => {
    const r = schema.safeParse(form(extra));
    expect(r.success).toBe(false);
    if (!r.success) expect(Object.keys(fieldErrorsByPath(r.error))).toContain(field);
  });

  it('ชุดรวมต้องเลือกอย่างน้อย 2 ชิ้น และใส่ตัวเองไม่ได้', () => {
    const one = schema.safeParse(form({ type: 'bundle', slug: 'bundle-3', bundle_items: 'weekly-report' }));
    expect(one.success).toBe(false);
    if (!one.success) expect(fieldErrorsByPath(one.error).bundle_items).toContain('2');
    const self = schema.safeParse(form({ type: 'bundle', slug: 'bundle-3', bundle_items: ['bundle-3', 'a'] }));
    expect(self.success).toBe(false);
    const ok = schema.safeParse(form({ type: 'bundle', slug: 'bundle-3', bundle_items: ['a', 'b', 'a'] }));
    expect(ok.success && ok.data.bundle_items).toEqual(['a', 'b']);
  });

  it('สินค้าชิ้นเดียว ล้างรายการในชุดที่ติ๊กค้าง', () => {
    const r = schema.safeParse(form({ type: 'single', bundle_items: ['a', 'b'] }));
    expect(r.success && r.data.bundle_items).toEqual([]);
  });

  it('รับ updated_at แบบ Postgres (ไมโครวินาที)', () => {
    const r = schema.safeParse(form({ updated_at: '2026-12-16T01:02:03.123456+00:00' }));
    expect(r.success).toBe(true);
  });

  it('ลิงก์ทำสำเนาต้องขึ้นต้นด้วย https://docs.google.com/spreadsheets/', () => {
    const ok = secretFormSchema.safeParse({ copy_url: ' https://docs.google.com/spreadsheets/d/abc/copy ', confirm: 'yes' });
    expect(ok.success && ok.data.copy_url).toBe('https://docs.google.com/spreadsheets/d/abc/copy');
    for (const bad of [
      'https://docs.google.com/document/d/abc/copy',
      'https://docs.google.com.evil.com/spreadsheets/d/abc',
      'http://docs.google.com/spreadsheets/d/abc',
      'https://drive.google.com/file/d/abc',
      '',
    ]) {
      expect(secretFormSchema.safeParse({ copy_url: bad, confirm: 'yes' }).success).toBe(false);
    }
  });
});

/* ------------------------------------------------------------------------- */

describe('audit: ค่าเก่า → ค่าใหม่', () => {
  it('เก็บเฉพาะช่องที่เปลี่ยน', () => {
    expect(buildChanges({ a: 1, b: 'x', c: ['1'] }, { a: 2, b: 'x', c: ['1'] })).toEqual({ a: { old: 1, new: 2 } });
  });
  it('ช่องลับเก็บแค่ changed', () => {
    const changes = buildChanges({ url: 'https://docs.google.com/a' }, { url: 'https://docs.google.com/b' }, new Set(['url']));
    expect(changes).toEqual({ url: { changed: true } });
    expect(JSON.stringify(changes)).not.toContain('docs.google.com');
  });
  it('ข้อความยาวถูกย่อ และทั้งก้อนไม่เกินขนาดที่ฐานข้อมูลรับ', () => {
    const long = 'ก'.repeat(5000);
    const lists = Array.from({ length: 30 }, (_, i) => `${'ข'.repeat(290)}${i}`);
    const changes = buildChanges(
      { description: '', features: [], includes: [], requirements: [] },
      { description: long, features: lists, includes: lists, requirements: lists.slice(0, 20) },
    );
    expect(jsonBytes({ slug: 'x', changes })).toBeLessThan(10_000);
    expect(JSON.stringify(changes.description)).toContain('ยาว 5000 ตัว');
  });
});

/* ------------------------------------------------------------------------- */

describe('เรียงลำดับ', () => {
  const list = [
    { id: 'a', sort_order: 10 },
    { id: 'b', sort_order: 20 },
    { id: 'c', sort_order: 30 },
  ];
  it('สลับค่ากับตัวข้างเคียง', () => {
    expect(planMove(list, 'b', 'up')).toEqual([
      { id: 'b', from: 20, to: 10 },
      { id: 'a', from: 10, to: 20 },
    ]);
    expect(planMove(list, 'b', 'down')).toEqual([
      { id: 'b', from: 20, to: 30 },
      { id: 'c', from: 30, to: 20 },
    ]);
  });
  it('บนสุด/ล่างสุด/ไม่พบ = ไม่ทำอะไร', () => {
    expect(planMove(list, 'a', 'up')).toEqual([]);
    expect(planMove(list, 'c', 'down')).toEqual([]);
    expect(planMove(list, 'zzz', 'up')).toEqual([]);
  });
  it('ค่าซ้ำกัน: จัดเลขใหม่ทั้งรายการ', () => {
    const dup = [
      { id: 'a', sort_order: 0 },
      { id: 'b', sort_order: 0 },
      { id: 'c', sort_order: 0 },
    ];
    expect(planMove(dup, 'c', 'up')).toEqual([
      { id: 'a', from: 0, to: 10 },
      { id: 'c', from: 0, to: 20 },
      { id: 'b', from: 0, to: 30 },
    ]);
  });
});

/* ------------------------------------------------------------------------- */

function record(overrides: Partial<AdminProductRecord>): AdminProductRecord {
  return {
    id: 'id-' + (overrides.slug ?? 'x'),
    slug: 'x',
    name: 'X',
    tagline: null,
    description: null,
    price_satang: 19900,
    compare_at_satang: null,
    badge: null,
    cover_url: null,
    screenshots: [],
    youtube_id: null,
    features: [],
    includes: [],
    requirements: [],
    faq: [],
    type: 'single',
    bundle_items: [],
    status: 'draft',
    sort_order: 10,
    updated_at: '2026-12-16T01:00:00.000001+00:00',
    ...overrides,
  };
}

function fakeRepo(initial: AdminProductRecord[], options: { failAudit?: boolean } = {}) {
  const rows = initial.map((r) => ({ ...r }));
  const secrets = new Map<string, string>();
  const audits: { action: string; id: string; detail: Record<string, JsonValue> }[] = [];
  let tick = 2;
  const repo: AdminProductRepository = {
    async getProduct(id) {
      return rows.find((r) => r.id === id) ?? null;
    },
    async listProducts() {
      return [...rows].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    },
    async findBySlugs(slugs) {
      return rows.filter((r) => slugs.includes(r.slug));
    },
    async findBundlesContaining(slug) {
      return rows.filter((r) => r.type === 'bundle' && r.bundle_items.includes(slug));
    },
    async insertProduct(row) {
      if (rows.some((r) => r.slug === row.slug)) return { ok: false, kind: 'duplicate_slug' };
      const created = record({ ...(row as ProductWritable), id: `new-${row.slug}`, sort_order: row.sort_order });
      rows.push(created);
      return { ok: true, id: created.id, updatedAt: created.updated_at };
    },
    async updateProduct(id, expected, row) {
      const r = rows.find((x) => x.id === id && x.updated_at === expected);
      if (!r) return { ok: false, kind: 'stale' };
      if (rows.some((x) => x.id !== id && x.slug === row.slug)) return { ok: false, kind: 'duplicate_slug' };
      Object.assign(r, row, { updated_at: `2026-12-16T01:00:0${tick++}.000000+00:00` });
      return { ok: true, updatedAt: r.updated_at };
    },
    async setSortOrder(id, expected, next) {
      const r = rows.find((x) => x.id === id && x.sort_order === expected);
      if (!r) return false;
      r.sort_order = next;
      return true;
    },
    async getSecret(id) {
      return secrets.get(id) ?? null;
    },
    async upsertSecret(id, url) {
      secrets.set(id, url);
    },
    async audit(action, id, detail) {
      if (options.failAudit) throw new Error('audit down');
      audits.push({ action, id, detail });
    },
  };
  return { repo, rows, secrets, audits };
}

function parsed(extra: Record<string, unknown>) {
  const r = schema.safeParse(form(extra));
  if (!r.success) throw new Error(JSON.stringify(fieldErrorsByPath(r.error)));
  return r.data;
}

describe('บันทึกสินค้า', () => {
  it('สร้างใหม่ ต่อท้ายลำดับ และบันทึก audit', async () => {
    const { repo, rows, audits } = fakeRepo([record({ slug: 'a', sort_order: 40 })]);
    const result = await saveProduct(repo, parsed({ slug: 'new-one', name: 'ใหม่' }), null);
    expect(result).toMatchObject({ ok: true, changed: true, auditFailed: false });
    expect(rows.find((r) => r.slug === 'new-one')?.sort_order).toBe(50);
    expect(audits[0].action).toBe('admin.product.create');
  });

  it('แก้ราคา: audit เก็บราคาเก่า → ใหม่ (สตางค์)', async () => {
    const p = record({ slug: 'weekly-report', name: 'รายงานประจำสัปดาห์' });
    const { repo, rows, audits } = fakeRepo([p]);
    const result = await saveProduct(repo, parsed({ price: '249', updated_at: p.updated_at }), { id: p.id });
    expect(result).toMatchObject({ ok: true, changed: true });
    expect(rows[0].price_satang).toBe(24900);
    expect(audits[0]).toMatchObject({
      action: 'admin.product.update',
      detail: { changes: { price_satang: { old: 19900, new: 24900 } } },
    });
  });

  it('ไม่มีอะไรเปลี่ยน = ไม่เขียน ไม่บันทึก audit', async () => {
    const p = record({ slug: 'weekly-report', name: 'รายงานประจำสัปดาห์' });
    const { repo, audits } = fakeRepo([p]);
    const result = await saveProduct(repo, parsed({ updated_at: p.updated_at }), { id: p.id });
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(audits).toHaveLength(0);
  });

  it('มีคนบันทึกจากอีกเครื่องหลังเปิดฟอร์ม = stale', async () => {
    const p = record({ slug: 'weekly-report' });
    const { repo } = fakeRepo([p]);
    const result = await saveProduct(repo, parsed({ price: '1', updated_at: '2026-12-15T00:00:00Z' }), { id: p.id });
    expect(result).toEqual({ ok: false, kind: 'stale' });
  });

  it('slug ซ้ำ = duplicate_slug', async () => {
    const { repo } = fakeRepo([record({ slug: 'weekly-report' })]);
    expect(await saveProduct(repo, parsed({}), null)).toEqual({ ok: false, kind: 'duplicate_slug' });
  });

  it('ชุดรวม: สินค้าในชุดต้องมีจริงและเป็นชิ้นเดียว', async () => {
    const { repo } = fakeRepo([
      record({ slug: 'a' }),
      record({ slug: 'b' }),
      record({ slug: 'old-bundle', type: 'bundle', bundle_items: ['a', 'b'] }),
    ]);
    const missing = await saveProduct(repo, parsed({ type: 'bundle', slug: 'nb', bundle_items: ['a', 'zzz'] }), null);
    expect(missing).toMatchObject({ ok: false, kind: 'invalid_bundle' });
    const nested = await saveProduct(repo, parsed({ type: 'bundle', slug: 'nb', bundle_items: ['a', 'old-bundle'] }), null);
    expect(nested).toMatchObject({ ok: false, kind: 'invalid_bundle' });
    const ok = await saveProduct(repo, parsed({ type: 'bundle', slug: 'nb', bundle_items: ['a', 'b'] }), null);
    expect(ok).toMatchObject({ ok: true });
  });

  it('สินค้าที่อยู่ในชุดรวม เปลี่ยน slug ไม่ได้', async () => {
    const a = record({ slug: 'a' });
    const { repo } = fakeRepo([a, record({ slug: 'b' }), record({ slug: 'set', name: 'ชุด 3 ชิ้น', type: 'bundle', bundle_items: ['a', 'b'] })]);
    const result = await saveProduct(repo, parsed({ slug: 'a-renamed', updated_at: a.updated_at }), { id: a.id });
    expect(result).toEqual({ ok: false, kind: 'used_in_bundle', bundles: ['ชุด 3 ชิ้น'], reason: 'slug' });
  });

  it('audit ล้มเหลว: ข้อมูลบันทึกแล้วแต่แจ้งแอดมิน', async () => {
    const { repo } = fakeRepo([], { failAudit: true });
    expect(await saveProduct(repo, parsed({}), null)).toMatchObject({ ok: true, auditFailed: true });
  });
});

describe('เลื่อนลำดับกับฐานข้อมูล (ของปลอม)', () => {
  it('เลื่อนขึ้นแล้วลำดับเปลี่ยน + audit', async () => {
    const { repo, audits } = fakeRepo([
      record({ slug: 'a', name: 'A', sort_order: 10 }),
      record({ slug: 'b', name: 'B', sort_order: 20 }),
    ]);
    expect(await moveProduct(repo, 'id-b', 'up')).toMatchObject({ ok: true, moved: true });
    expect((await repo.listProducts()).map((p) => p.slug)).toEqual(['b', 'a']);
    expect(audits[0]).toMatchObject({ action: 'admin.product.move', detail: { position: { old: 2, new: 1 } } });
  });
  it('ไม่พบสินค้า', async () => {
    const { repo } = fakeRepo([]);
    expect(await moveProduct(repo, 'nope', 'up')).toEqual({ ok: false, kind: 'not_found' });
  });
});

describe('ลิงก์ทำสำเนา (ลับ)', () => {
  const url = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/copy';

  it('บันทึกแล้ว audit ไม่มีตัวลิงก์', async () => {
    const p = record({ slug: 'a' });
    const { repo, secrets, audits } = fakeRepo([p]);
    expect(await saveProductSecret(repo, p.id, url)).toMatchObject({ ok: true, changed: true });
    expect(secrets.get(p.id)).toBe(url);
    expect(audits[0].action).toBe('admin.product.secret');
    expect(JSON.stringify(audits)).not.toContain('docs.google.com');
    expect(JSON.stringify(audits)).not.toContain('1AbC');
  });

  it('ลิงก์เดิม = ไม่บันทึกซ้ำ', async () => {
    const p = record({ slug: 'a' });
    const { repo, audits } = fakeRepo([p]);
    await saveProductSecret(repo, p.id, url);
    expect(await saveProductSecret(repo, p.id, url)).toMatchObject({ ok: true, changed: false });
    expect(audits).toHaveLength(1);
  });

  it('แสดงแบบซ่อนบางส่วน', () => {
    const masked = maskCopyUrl(url);
    expect(masked).toContain('https://docs.google.com/spreadsheets/d/1AbC');
    expect(masked).toContain('6789/copy');
    expect(masked).not.toContain('EfGhIjKl');
  });
});

describe('ชุดรวม: ประหยัดเท่าไร', () => {
  it('คิดจากราคาจริง', () => {
    expect(bundleSavings(39900, [19900, 14900, 14900])).toEqual({
      separateSatang: 49700,
      savingsSatang: 9800,
      savingsPercent: 19,
      moreExpensive: false,
    });
    expect(bundleSavings(60000, [19900, 19900]).moreExpensive).toBe(true);
  });
});

/* ------------------------------------------------------------------------- */

import { announcementLines, SHOP_CLOSED_MESSAGE } from '../../src/lib/products';
import { deliveryEmail } from '../../src/lib/admin/orders/email-templates';

describe('แถบประกาศ + ปิดรับออร์เดอร์', () => {
  it('เปิดร้านและไม่มีประกาศ = ไม่มีแถบ', () => {
    expect(announcementLines({ shopOpen: true, announcement: null })).toEqual([]);
  });
  it('ปิดรับออร์เดอร์ = มีแถบปิดรับชั่วคราวเองแม้ไม่ได้พิมพ์ประกาศ', () => {
    expect(announcementLines({ shopOpen: false, announcement: null })).toEqual([SHOP_CLOSED_MESSAGE]);
  });
  it('ปิดร้าน + มีประกาศ = แสดงทั้งสองบรรทัด', () => {
    expect(announcementLines({ shopOpen: false, announcement: 'หยุด 1 ม.ค.' })).toEqual([SHOP_CLOSED_MESSAGE, 'หยุด 1 ม.ค.']);
  });
});

describe('อีเมลส่งไฟล์ชุดรวม', () => {
  it('ใส่ลิงก์ทำสำเนาครบทุกชิ้นในชุด ตามลำดับ', () => {
    const links = [
      { name: 'รายงานประจำสัปดาห์', url: 'https://docs.google.com/spreadsheets/d/AAA/copy' },
      { name: 'ติดตามงานทีม', url: 'https://docs.google.com/spreadsheets/d/BBB/copy' },
      { name: 'สรุปวันลาและ OT', url: 'https://docs.google.com/spreadsheets/d/CCC/copy' },
    ];
    const draft = deliveryEmail(
      { customerName: 'ทดสอบ', customerEmail: 'a@example.com', productName: 'ชุดรวม 3 ชิ้น', code: 'MS-ABCDE' },
      links,
      'https://example.com/how-to-get',
    );
    const body = draft.body;
    expect(body).toContain('ทั้งชุด');
    for (const link of links) expect(body).toContain(link.url);
    expect(body.indexOf('AAA')).toBeLessThan(body.indexOf('BBB'));
    expect(body.indexOf('BBB')).toBeLessThan(body.indexOf('CCC'));
    expect(body).toContain('3. สรุปวันลาและ OT');
  });
});
