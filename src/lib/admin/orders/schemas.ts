/**
 * zod ของหลังบ้านส่วนออร์เดอร์ (กติกาข้อ 4: ตรวจทุกค่าที่มาจากเบราว์เซอร์ฝั่งเซิร์ฟเวอร์)
 * ใช้กับ guardAdminForm (ฟอร์ม POST) และ query string ของหน้ารายการ
 */
import { z } from 'zod';
import { ORDER_STATUSES } from '../../orders/format';
import { ORDER_CODE_PATTERN } from '../../orders/codes';
import { cleanMultiLine, cleanSingleLine, WRONG_TYPE_MESSAGE } from '../../security/validate';

/** ทุกปุ่มต้องกดยืนยันก่อน (SafeForm ใส่ค่า "yes" ให้หลังกด OK ในกล่องยืนยัน) */
const confirmSchema = z.literal('yes', { error: 'กรุณากดยืนยันในกล่องที่เด้งขึ้นมาก่อน' });

/**
 * เลขอ้างอิงรายการจากแอปธนาคาร: ตัดช่องว่าง/ขีดกลางแบบอื่นออก แปลงเป็นตัวใหญ่
 * เพื่อให้เลขเดียวกันที่พิมพ์ต่างกันเล็กน้อย (เว้นวรรค, ตัวเล็ก) ถูกนับว่าซ้ำ
 */
export function normalizeBankRef(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\s​﻿]+/g, '')
    .replace(/[‐-―−]/g, '-')
    .toUpperCase();
}

export const bankRefSchema = z.preprocess(
  (v) => (typeof v === 'string' ? normalizeBankRef(v) : v ?? ''),
  z
    .string({ error: WRONG_TYPE_MESSAGE })
    .min(1, { error: 'กรุณากรอกเลขอ้างอิงรายการจากแอปธนาคาร' })
    .regex(/^[A-Z0-9][A-Z0-9-]{3,49}$/, {
      error: 'เลขอ้างอิงใช้ได้เฉพาะตัวอักษรอังกฤษ ตัวเลข และขีด (-) ยาว 4–50 ตัว',
    }),
);

export const verifyFormSchema = z.object({ bank_ref: bankRefSchema, confirm: confirmSchema });

export const REJECT_REASONS = {
  amount_mismatch: 'ยอดเงินที่ได้รับไม่ตรงกับยอดที่ต้องโอน',
  not_found: 'ไม่พบเงินเข้าบัญชีร้านตามยอดและเวลาที่แจ้ง',
  other: 'อื่นๆ',
} as const;
export type RejectReasonKey = keyof typeof REJECT_REASONS;

const REJECT_DETAIL_MAX = 300;

/** เหตุผลที่ปฏิเสธ (ลูกค้าเห็นข้อความนี้ในหน้าเช็กสถานะ) */
export const rejectFormSchema = z
  .object({
    reason: z.enum(Object.keys(REJECT_REASONS) as [RejectReasonKey, ...RejectReasonKey[]], {
      error: 'กรุณาเลือกเหตุผล',
    }),
    detail: z.preprocess(
      (v) => (typeof v === 'string' ? cleanSingleLine(v) : v ?? ''),
      z.string({ error: WRONG_TYPE_MESSAGE }).max(REJECT_DETAIL_MAX, {
        error: `รายละเอียดยาวเกิน ${REJECT_DETAIL_MAX} ตัวอักษร`,
      }),
    ),
    confirm: confirmSchema,
  })
  .superRefine((value, ctx) => {
    if (value.reason === 'other' && value.detail === '') {
      ctx.addIssue({ code: 'custom', path: ['detail'], message: 'เลือก "อื่นๆ" ต้องพิมพ์เหตุผลด้วย' });
    }
  })
  .transform((value) => ({
    reason:
      value.reason === 'other'
        ? value.detail
        : value.detail
          ? `${REJECT_REASONS[value.reason]} (${value.detail})`
          : REJECT_REASONS[value.reason],
  }));

export const deliverFormSchema = z.object({ confirm: confirmSchema });

export const ADMIN_NOTE_MAX = 2000;

export const noteFormSchema = z.object({
  note: z.preprocess(
    (v) => (typeof v === 'string' ? cleanMultiLine(v) : v ?? ''),
    z.string({ error: WRONG_TYPE_MESSAGE }).max(ADMIN_NOTE_MAX, { error: `โน้ตยาวเกิน ${ADMIN_NOTE_MAX} ตัวอักษร` }),
  ),
  confirm: confirmSchema,
});

/** รหัสออร์เดอร์ใน URL หลังบ้าน (ต้องเป็นรูปมาตรฐานเป๊ะ ไม่แปลงให้) */
export const adminOrderCodeSchema = z.string().regex(ORDER_CODE_PATTERN);

/* ---------------------------------------------------------------------------
 * query string ของ /admin/orders
 * ค่าผิดรูปไม่ error ให้ใช้ค่าเริ่มต้นแทน (หน้ารายการเปิดได้เสมอ)
 * ------------------------------------------------------------------------- */

export type OrderSearch = { kind: 'email' | 'code'; pattern: string } | null;

/** ค้นได้ด้วยเลขออร์เดอร์ (ทั้งเลขหรือบางส่วน) หรืออีเมล (ทั้งหมดหรือบางส่วน) */
const SEARCH_CHARS = /^[A-Za-z0-9@._+-]{1,100}$/;

/** escape อักขระพิเศษของ LIKE (% _ \) ให้ค้นแบบตรงตัว */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function parseSearch(raw: string): { search: OrderSearch; invalid: boolean } {
  const q = cleanSingleLine(raw).replace(/\s+/g, '');
  if (q === '') return { search: null, invalid: false };
  if (!SEARCH_CHARS.test(q)) return { search: null, invalid: true };
  if (q.includes('@')) return { search: { kind: 'email', pattern: `%${escapeLike(q.toLowerCase())}%` }, invalid: false };
  return { search: { kind: 'code', pattern: `%${escapeLike(q.toUpperCase())}%` }, invalid: false };
}

export const STATUS_FILTERS = ['all', ...ORDER_STATUSES] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface OrdersListQuery {
  status: StatusFilter;
  q: string;
  search: OrderSearch;
  searchInvalid: boolean;
  page: number;
}

export function parseOrdersListQuery(params: URLSearchParams): OrdersListQuery {
  const status = z.enum(STATUS_FILTERS).catch('all').parse(params.get('status') ?? 'all');
  const q = (params.get('q') ?? '').slice(0, 100);
  const page = z.coerce.number().int().min(1).max(10_000).catch(1).parse(params.get('page') ?? '1');
  const { search, invalid } = parseSearch(q);
  return { status, q: cleanSingleLine(q), search, searchInvalid: invalid, page };
}
