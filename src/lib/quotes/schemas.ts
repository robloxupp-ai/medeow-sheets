/**
 * schema zod ของฟอร์มขอใบเสนอราคา (POST /api/quotes) ตรวจฝั่งเซิร์ฟเวอร์ (กติกาข้อ 4)
 * z.object ตัดช่องที่ไม่รู้จักทิ้ง (เช่น status, admin_note ที่มีคนแอบส่งมา จะไม่ถูกบันทึก)
 * ไฟล์แนบตรวจแค่ว่า "เป็นไฟล์หรือไม่ได้แนบ" ที่นี่ ชนิดจริงและขนาดตรวจต่อใน submitQuote()
 */
import { z } from 'zod';
import {
  cleanSingleLine,
  consentSchema,
  emailSchema,
  longTextSchema,
  nameSchema,
  shortTextSchema,
  WRONG_TYPE_MESSAGE,
} from '../security/validate';
import {
  DEADLINE_MAX_DAYS,
  FREQUENCY_OPTIONS,
  HOURS_MAX,
  TOOL_OPTIONS,
  type FrequencyKey,
  type ToolKey,
} from './options';

const DAY_MS = 24 * 3_600_000;
const BANGKOK_OFFSET_MS = 7 * 3_600_000;

/** วันที่ตามเวลาไทย รูปแบบ YYYY-MM-DD */
export function bangkokDate(at: Date): string {
  return new Date(at.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

const frequencyValues = FREQUENCY_OPTIONS.map((o) => o.value) as [FrequencyKey, ...FrequencyKey[]];
const toolValues = TOOL_OPTIONS.map((o) => o.value) as [ToolKey, ...ToolKey[]];

const choice = <T extends string>(values: [T, ...T[]], requiredMessage: string) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : v ?? ''),
    z
      .string({ error: WRONG_TYPE_MESSAGE })
      .min(1, { error: requiredMessage })
      .pipe(z.enum(values, { error: requiredMessage })),
  );

/** ชั่วโมงต่อครั้ง: ตัวเลขทศนิยมไม่เกิน 2 ตำแหน่ง มากกว่า 0 ไม่เกิน HOURS_MAX */
const hoursSchema = z.preprocess(
  (v) => (typeof v === 'string' ? cleanSingleLine(v).replace(',', '.') : v ?? ''),
  z
    .string({ error: WRONG_TYPE_MESSAGE })
    .min(1, { error: 'กรุณากรอกจำนวนชั่วโมงต่อครั้ง' })
    .regex(/^\d{1,4}(\.\d{1,2})?$/, { error: 'กรอกเป็นตัวเลข เช่น 2 หรือ 1.5' })
    .transform(Number)
    .refine((n) => n > 0, { error: 'จำนวนชั่วโมงต้องมากกว่า 0' })
    .refine((n) => n <= HOURS_MAX, { error: `กรอกได้ไม่เกิน ${HOURS_MAX} ชั่วโมงต่อครั้ง` }),
);

/** วันที่ต้องการงาน (YYYY-MM-DD ตาม <input type="date">) ตั้งแต่วันนี้ (เวลาไทย) ถึง DEADLINE_MAX_DAYS วันข้างหน้า */
function deadlineSchema(now: Date) {
  const today = bangkokDate(now);
  const latest = bangkokDate(new Date(now.getTime() + DEADLINE_MAX_DAYS * DAY_MS));
  return z.preprocess(
    (v) => (typeof v === 'string' ? cleanSingleLine(v) : v ?? ''),
    z
      .string({ error: WRONG_TYPE_MESSAGE })
      .min(1, { error: 'กรุณาเลือกวันที่ต้องการงาน' })
      .refine(
        (s) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
          const d = new Date(`${s}T00:00:00Z`);
          return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
        },
        { error: 'วันที่ไม่ถูกต้อง' },
      )
      // YYYY-MM-DD เทียบกันแบบข้อความได้ตรงตามลำดับวันที่
      .refine((s) => s >= today, { error: 'เลือกวันที่ตั้งแต่วันนี้เป็นต้นไป' })
      .refine((s) => s <= latest, { error: 'เลือกวันที่ไม่เกิน 1 ปีจากวันนี้' }),
  );
}

/** ไฟล์แนบ (ไม่บังคับ): ไม่ได้เลือกไฟล์ → null, เป็นไฟล์ → Blob, อย่างอื่น (ข้อความ, หลายไฟล์) → error */
const optionalFileSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null || v === '') return null;
    // เบราว์เซอร์ส่งไฟล์ว่าง (ขนาด 0 ชื่อว่าง) มาเมื่อไม่ได้เลือกไฟล์
    if (v instanceof Blob && v.size === 0) return null;
    return v;
  },
  z.union([z.null(), z.custom<Blob>((v) => v instanceof Blob, { error: 'แนบได้ 1 ไฟล์เท่านั้น' })], {
    error: 'แนบได้ 1 ไฟล์เท่านั้น',
  }),
);

const budgetSchema = shortTextSchema({ max: 100, required: false, label: 'งบประมาณ' }).transform(
  (s) => (s ? s : null),
);

export function quoteRequestSchema(now: Date = new Date()) {
  return z.object({
    name: nameSchema,
    email: emailSchema,
    task: longTextSchema({ label: 'รายละเอียดงาน' }),
    frequency: choice(frequencyValues, 'กรุณาเลือกว่าทำบ่อยแค่ไหน'),
    hours_each: hoursSchema,
    tool: choice(toolValues, 'กรุณาเลือกโปรแกรมที่ใช้'),
    file: optionalFileSchema,
    deadline: deadlineSchema(now),
    budget: budgetSchema,
    consent: consentSchema,
  });
}

export type QuoteRequestInput = z.output<ReturnType<typeof quoteRequestSchema>>;

/** แปลง key ของความถี่เป็นข้อความไทยที่เก็บลงฐานข้อมูล */
export function frequencyLabel(key: FrequencyKey): string {
  return FREQUENCY_OPTIONS.find((o) => o.value === key)?.label ?? key;
}
