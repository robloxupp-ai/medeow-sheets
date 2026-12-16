/**
 * zod ของหลังบ้านส่วนสินค้า (กติกาข้อ 4)
 *
 * ไฟล์นี้ใช้ได้ทั้งฝั่งเบราว์เซอร์และเซิร์ฟเวอร์: หน้าแก้สินค้าตรวจด้วย schema ตัวนี้ก่อนส่ง (เตือนเร็ว)
 * แล้ว API ตรวจซ้ำด้วยตัวเดียวกันฝั่งเซิร์ฟเวอร์ (ตัวที่ใช้ตัดสินจริง) ห้าม import โค้ดฝั่งเซิร์ฟเวอร์ที่นี่
 *
 * ขีดจำกัดทุกช่องตรงกับ CHECK ใน supabase/migrations/*_core_schema.sql
 * ราคา: กรอกเป็นบาท (ทศนิยมได้ 2 ตำแหน่ง) เก็บเป็นสตางค์ (จำนวนเต็ม) แปลงจากข้อความตรงๆ ไม่ผ่านเลขทศนิยม
 */
import { z } from 'zod';
import { cleanMultiLine, cleanSingleLine, WRONG_TYPE_MESSAGE } from '../../security/validate';
import { collectIndexed, collectIndexedObjects, type FormFields } from '../form-fields';

export const PRODUCT_STATUSES = ['draft', 'available', 'coming_soon'] as const;
export type AdminProductStatus = (typeof PRODUCT_STATUSES)[number];

export const PRODUCT_STATUS_LABELS: Readonly<Record<AdminProductStatus, string>> = {
  draft: 'ฉบับร่าง (ซ่อนจากหน้าร้าน)',
  available: 'พร้อมขาย',
  coming_soon: 'เร็วๆ นี้ (โชว์แต่ยังซื้อไม่ได้)',
};

export const PRODUCT_TYPES = ['single', 'bundle'] as const;
export type AdminProductType = (typeof PRODUCT_TYPES)[number];

export const PRODUCT_TYPE_LABELS: Readonly<Record<AdminProductType, string>> = {
  single: 'สินค้าชิ้นเดียว',
  bundle: 'ชุดรวม (หลายชิ้น)',
};

/** ขีดจำกัดของแต่ละช่อง (ตรงกับฐานข้อมูล) */
export const PRODUCT_LIMITS = {
  slug: 80,
  name: 100,
  tagline: 200,
  description: 5000,
  badge: 30,
  imageUrl: 500,
  /** ราคาสูงสุด 100,000 บาท = 10,000,000 สตางค์ */
  maxPriceSatang: 10_000_000,
  lists: {
    features: { items: 30, length: 300, label: 'จุดเด่น' },
    includes: { items: 30, length: 300, label: 'สิ่งที่ได้รับ' },
    requirements: { items: 20, length: 300, label: 'สิ่งที่ต้องมี' },
  },
  screenshots: 12,
  faq: { items: 30, q: 200, a: 1000 },
  bundleItems: { min: 2, max: 10 },
} as const;

export type TextListField = keyof typeof PRODUCT_LIMITS.lists;
export const TEXT_LIST_FIELDS = Object.keys(PRODUCT_LIMITS.lists) as TextListField[];

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/* ---------------------------------------------------------------------------
 * ราคา บาท ↔ สตางค์
 * ------------------------------------------------------------------------- */

/**
 * "199" → 19900, "1,299.5" → 129950, "฿49.99" → 4999
 * คืน null ถ้าไม่ใช่ตัวเลขบาทที่ถูกต้อง (ทศนิยมเกิน 2 ตำแหน่ง, ติดลบ, ตัวอักษรอื่น)
 * แปลงจากข้อความตรงๆ ไม่ผ่าน parseFloat จึงไม่มีปัญหาเศษทศนิยม (0.1 + 0.2)
 */
export function bahtTextToSatang(text: string): number | null {
  const cleaned = text.normalize('NFKC').replace(/[\s,฿]/g, '').replace(/บาท$/, '');
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const baht = Number(match[1]);
  const satang = Number((match[2] ?? '').padEnd(2, '0'));
  return baht * 100 + satang;
}

/** 19900 → "199", 129950 → "1299.50" (ค่าเริ่มต้นในช่องกรอก ไม่มีจุลภาค) */
export function satangToBahtText(satang: number): string {
  const baht = Math.floor(satang / 100);
  const rest = satang % 100;
  return rest === 0 ? String(baht) : `${baht}.${String(rest).padStart(2, '0')}`;
}

/* ---------------------------------------------------------------------------
 * YouTube: รับทั้งรหัส 11 ตัว และลิงก์แบบต่างๆ
 * ------------------------------------------------------------------------- */

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** คืนรหัสคลิป 11 ตัว หรือ null ถ้าแกะไม่ได้ */
export function parseYoutubeId(value: string): string | null {
  const text = value.trim();
  if (YOUTUBE_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^(www\.|m\.)/, '');
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/')[1] ?? null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      const match = /^\/(?:shorts|embed|live)\/([^/]+)/.exec(url.pathname);
      id = match?.[1] ?? null;
    }
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

/* ---------------------------------------------------------------------------
 * ที่อยู่รูป
 * ------------------------------------------------------------------------- */

/**
 * ที่อยู่รูปที่ยอมให้บันทึก:
 *   - รูปที่อัปโหลดเข้า bucket product-images ของร้าน (ขึ้นต้นด้วย imageBase)
 *   - รูปในเว็บเอง /images/... (เช่น placeholder)
 * ห้ามรูปจากโดเมนอื่น: CSP (img-src) จะบล็อกอยู่แล้ว และกันการฝังลิงก์แปลกๆ
 */
export function isAllowedImageUrl(value: string, imageBase: string | null): boolean {
  if (value.length > PRODUCT_LIMITS.imageUrl) return false;
  if (/^\/images\/[A-Za-z0-9/_.-]+$/.test(value) && !value.includes('..')) return true;
  if (!imageBase || !value.startsWith(imageBase)) return false;
  const rest = value.slice(imageBase.length);
  return /^[A-Za-z0-9/_.-]+\.(jpg|png|webp)$/.test(rest) && !rest.includes('..');
}

/** ที่อยู่ public ของ bucket product-images เช่น https://xxxx.supabase.co/storage/v1/object/public/product-images/ */
export function productImageBase(supabaseUrl: string | undefined | null): string | null {
  const url = (supabaseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(url)) return null;
  return `${url}/storage/v1/object/public/product-images/`;
}

/* ---------------------------------------------------------------------------
 * schema
 * ------------------------------------------------------------------------- */

const text = (value: unknown) => (typeof value === 'string' ? value : value ?? '');
const single = (value: unknown) => (typeof value === 'string' ? cleanSingleLine(value) : value ?? '');
const multi = (value: unknown) => (typeof value === 'string' ? cleanMultiLine(value) : value ?? '');
const str = () => z.string({ error: WRONG_TYPE_MESSAGE });

/** ข้อความว่าง → null */
function optionalText(max: number, label: string, clean: (v: unknown) => unknown = single) {
  return z.preprocess(
    clean,
    str()
      .max(max, { error: `${label}ยาวเกิน ${max.toLocaleString('th-TH')} ตัวอักษร` })
      .transform((v) => (v === '' ? null : v)),
  );
}

/** แถวว่างถูกตัดทิ้งตอนบันทึก (แต่ตำแหน่ง error ยังตรงกับแถวที่กรอก) */
function textList(max: number, length: number, label: string) {
  return z
    .array(z.preprocess(single, str().max(length, { error: `${label}แต่ละข้อยาวไม่เกิน ${length} ตัวอักษร` })))
    .transform((items) => items.filter((item) => item !== ''))
    .refine((items) => items.length <= max, { error: `${label}ใส่ได้ไม่เกิน ${max} ข้อ` });
}

function priceField(label: string, required: boolean) {
  return z.preprocess(text, str()).transform((value, ctx) => {
    const trimmed = value.trim();
    if (trimmed === '') {
      if (required) ctx.addIssue({ code: 'custom', message: `กรุณากรอก${label}` });
      return null;
    }
    const satang = bahtTextToSatang(trimmed);
    if (satang === null) {
      ctx.addIssue({ code: 'custom', message: `${label}ต้องเป็นตัวเลขบาท ทศนิยมได้ 2 ตำแหน่ง เช่น 199 หรือ 49.50` });
      return z.NEVER;
    }
    if (satang <= 0) {
      ctx.addIssue({ code: 'custom', message: `${label}ต้องมากกว่า 0 บาท` });
      return z.NEVER;
    }
    if (satang > PRODUCT_LIMITS.maxPriceSatang) {
      ctx.addIssue({ code: 'custom', message: `${label}ต้องไม่เกิน 100,000 บาท` });
      return z.NEVER;
    }
    return satang;
  });
}

/** ทุกปุ่มบันทึกต้องกดยืนยันในกล่องที่เด้งขึ้นมาก่อน (SafeForm ใส่ confirm=yes ให้) */
export const confirmSchema = z.literal('yes', { error: 'กรุณากดยืนยันในกล่องที่เด้งขึ้นมาก่อน' });

/** รวมช่องรายการ "features.0", "faq.0.q" ฯลฯ เป็น array ก่อนตรวจ */
export function normalizeProductFields(fields: unknown): unknown {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return fields;
  const f = fields as FormFields;
  const bundle = f.bundle_items;
  return {
    slug: f.slug,
    name: f.name,
    tagline: f.tagline,
    description: f.description,
    price: f.price,
    compare_at: f.compare_at,
    badge: f.badge,
    cover_url: f.cover_url,
    youtube: f.youtube,
    type: f.type,
    status: f.status,
    bundle_items: bundle === undefined ? [] : Array.isArray(bundle) ? bundle : [bundle],
    features: collectIndexed(f, 'features'),
    includes: collectIndexed(f, 'includes'),
    requirements: collectIndexed(f, 'requirements'),
    screenshots: collectIndexed(f, 'screenshots'),
    faq: collectIndexedObjects(f, 'faq', ['q', 'a']),
    updated_at: f.updated_at,
    confirm: f.confirm,
  };
}

/**
 * schema ของฟอร์มสินค้า
 * @param imageBase ที่อยู่ public ของ bucket product-images (จาก productImageBase) ใช้ตรวจที่อยู่รูป
 */
export function createProductFormSchema(imageBase: string | null) {
  const imageUrl = (label: string) =>
    z.preprocess(single, str()).refine((value) => value === '' || isAllowedImageUrl(value, imageBase), {
      error: `${label}ต้องเป็นรูปที่อัปโหลดผ่านปุ่มอัปโหลดของหลังบ้าน`,
    });

  const { lists, faq, screenshots, bundleItems } = PRODUCT_LIMITS;

  return z.preprocess(
    normalizeProductFields,
    z
      .object({
        slug: z.preprocess(
          (v) => (typeof v === 'string' ? cleanSingleLine(v).toLowerCase() : v ?? ''),
          str()
            .min(1, { error: 'กรุณากรอกชื่อในลิงก์ (slug)' })
            .max(PRODUCT_LIMITS.slug, { error: `ชื่อในลิงก์ยาวไม่เกิน ${PRODUCT_LIMITS.slug} ตัว` })
            .regex(SLUG_PATTERN, {
              error: 'ชื่อในลิงก์ใช้ได้เฉพาะ a-z ตัวเล็ก ตัวเลข และขีด (-) คั่นคำ เช่น weekly-report',
            }),
        ),
        name: z.preprocess(
          single,
          str()
            .min(1, { error: 'กรุณากรอกชื่อสินค้า' })
            .max(PRODUCT_LIMITS.name, { error: `ชื่อสินค้ายาวไม่เกิน ${PRODUCT_LIMITS.name} ตัวอักษร` }),
        ),
        tagline: optionalText(PRODUCT_LIMITS.tagline, 'คำโปรย'),
        description: optionalText(PRODUCT_LIMITS.description, 'รายละเอียด', multi),
        price: priceField('ราคา', true),
        compare_at: priceField('ราคาก่อนลด', false),
        badge: optionalText(PRODUCT_LIMITS.badge, 'ป้าย'),
        cover_url: imageUrl('รูปปก').transform((v) => (v === '' ? null : v)),
        youtube: z.preprocess(single, str()).transform((value, ctx) => {
          if (value === '') return null;
          const id = parseYoutubeId(value);
          if (!id) {
            ctx.addIssue({ code: 'custom', message: 'ลิงก์ YouTube ไม่ถูกต้อง วางลิงก์คลิป หรือรหัสคลิป 11 ตัว' });
            return z.NEVER;
          }
          return id;
        }),
        type: z.enum(PRODUCT_TYPES, { error: 'กรุณาเลือกชนิดสินค้า' }),
        status: z.enum(PRODUCT_STATUSES, { error: 'กรุณาเลือกสถานะ' }),
        bundle_items: z
          .array(
            z.preprocess(
              (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
              str().regex(SLUG_PATTERN, { error: 'สินค้าในชุดไม่ถูกต้อง' }),
            ),
          )
          .max(bundleItems.max, { error: `ชุดรวมใส่สินค้าได้ไม่เกิน ${bundleItems.max} ชิ้น` })
          .transform((items) => [...new Set(items)]),
        features: textList(lists.features.items, lists.features.length, lists.features.label),
        includes: textList(lists.includes.items, lists.includes.length, lists.includes.label),
        requirements: textList(lists.requirements.items, lists.requirements.length, lists.requirements.label),
        screenshots: z
          .array(imageUrl('ภาพหน้าจอ'))
          .transform((items) => items.filter((item) => item !== ''))
          .refine((items) => items.length <= screenshots, { error: `ภาพหน้าจอใส่ได้ไม่เกิน ${screenshots} รูป` }),
        faq: z
          .array(
            z
              .object({
                q: z.preprocess(single, str().max(faq.q, { error: `คำถามยาวไม่เกิน ${faq.q} ตัวอักษร` })),
                a: z.preprocess(multi, str().max(faq.a, { error: `คำตอบยาวไม่เกิน ${faq.a} ตัวอักษร` })),
              })
              .superRefine((row, ctx) => {
                if (row.q === '' && row.a !== '') ctx.addIssue({ code: 'custom', path: ['q'], message: 'กรุณากรอกคำถาม' });
                if (row.q !== '' && row.a === '') ctx.addIssue({ code: 'custom', path: ['a'], message: 'กรุณากรอกคำตอบ' });
              }),
          )
          .transform((rows) => rows.filter((row) => row.q !== '' || row.a !== ''))
          .refine((rows) => rows.length <= faq.items, { error: `คำถามที่พบบ่อยใส่ได้ไม่เกิน ${faq.items} ข้อ` }),
        /** เวลาแก้ล่าสุดตอนเปิดฟอร์ม (หน้าแก้สินค้าเท่านั้น) ใช้กันบันทึกทับงานที่แก้จากอีกเครื่อง */
        updated_at: z.preprocess(
          (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined),
          z.iso.datetime({ offset: true, error: 'ข้อมูลฟอร์มไม่ครบ กรุณารีเฟรชหน้า' }).optional(),
        ),
        confirm: confirmSchema,
      })
      .superRefine((value, ctx) => {
        if (value.compare_at !== null && value.price !== null && value.compare_at <= value.price) {
          ctx.addIssue({ code: 'custom', path: ['compare_at'], message: 'ราคาก่อนลดต้องมากกว่าราคาขาย (หรือเว้นว่าง)' });
        }
        if (value.type === 'bundle' && value.bundle_items.length < bundleItems.min) {
          ctx.addIssue({ code: 'custom', path: ['bundle_items'], message: `ชุดรวมต้องเลือกสินค้าอย่างน้อย ${bundleItems.min} ชิ้น` });
        }
        if (value.type === 'bundle' && value.bundle_items.includes(value.slug)) {
          ctx.addIssue({ code: 'custom', path: ['bundle_items'], message: 'ชุดรวมใส่ตัวเองเป็นสินค้าในชุดไม่ได้' });
        }
      })
      .transform((value) => ({
        ...value,
        price: value.price as number,
        // สินค้าชิ้นเดียวไม่มีรายการในชุด (ฐานข้อมูลบังคับ) ล้างค่าที่อาจติ๊กค้างไว้ตอนเปลี่ยนชนิด
        bundle_items: value.type === 'bundle' ? value.bundle_items : [],
      })),
  );
}

export type ProductFormInput = z.output<ReturnType<typeof createProductFormSchema>>;

/* ---------------------------------------------------------------------------
 * ลิงก์ทำสำเนา (ลับ)
 * ------------------------------------------------------------------------- */

export const COPY_URL_PREFIX = 'https://docs.google.com/spreadsheets/';

export const secretFormSchema = z.object({
  copy_url: z.preprocess(
    (v) => (typeof v === 'string' ? cleanSingleLine(v).replace(/\s+/g, '') : v ?? ''),
    str()
      .min(1, { error: 'กรุณาวางลิงก์ทำสำเนา' })
      .max(PRODUCT_LIMITS.imageUrl, { error: 'ลิงก์ยาวเกิน 500 ตัวอักษร' })
      .refine((v) => v.startsWith(COPY_URL_PREFIX), {
        error: `ลิงก์ต้องขึ้นต้นด้วย ${COPY_URL_PREFIX}`,
      })
      .refine(
        (v) => {
          try {
            return new URL(v).hostname === 'docs.google.com';
          } catch {
            return false;
          }
        },
        { error: 'ลิงก์ไม่ถูกต้อง' },
      ),
  ),
  confirm: confirmSchema,
});

/* ---------------------------------------------------------------------------
 * อื่นๆ
 * ------------------------------------------------------------------------- */

export const productIdSchema = z.uuid();

export const moveFormSchema = z.object({
  direction: z.enum(['up', 'down'], { error: 'ทิศทางไม่ถูกต้อง' }),
});

/** ฟอร์มอัปโหลดรูป: ไฟล์ตรวจแยกด้วย checkUploadedFile (magic bytes) */
export const imageUploadFormSchema = z.object({
  file: z.unknown(),
  kind: z.enum(['cover', 'screenshot']).default('screenshot'),
});

/** ขนาดรูปสินค้าสูงสุด (ตรงกับ file_size_limit ของ bucket product-images) */
export const PRODUCT_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
