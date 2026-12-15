import { describe, expect, it, vi } from 'vitest';
import { checkUploadedFile, XLSX_TYPE } from '../../src/lib/security/files';
import { guardForm } from '../../src/lib/security/guard';
import type { SecurityConfig } from '../../src/lib/security/config.server';
import { QUOTE_FILE_MAX_BYTES, QUOTE_FILE_TYPES } from '../../src/lib/quotes/options';
import { bangkokDate, quoteRequestSchema } from '../../src/lib/quotes/schemas';
import { submitQuote, type NewQuote, type QuoteRepository } from '../../src/lib/quotes/service';

/* ----------------------------------------------------------------------------
 * ตัวช่วยสร้างไฟล์ทดสอบ
 * -------------------------------------------------------------------------- */

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d];
const PDF = [...new TextEncoder().encode('%PDF-1.7\n')];
const EXE = [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00];

/** ZIP แบบ stored (ไม่บีบอัด) ที่มีไฟล์ตามชื่อที่ให้ (เนื้อไฟล์ว่าง) พอให้ตัวตรวจอ่านสารบัญได้ */
function makeZip(names: string[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: number[] = [];
  const central: number[] = [];
  const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
  for (const name of names) {
    const nameBytes = [...enc.encode(name)];
    const offset = locals.length;
    locals.push(
      ...[0x50, 0x4b, 0x03, 0x04], ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(0), ...u32(0), ...u16(nameBytes.length), ...u16(0), ...nameBytes,
    );
    central.push(
      ...[0x50, 0x4b, 0x01, 0x02], ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(0), ...u32(0), ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0),
      ...u16(0), ...u32(0), ...u32(offset), ...nameBytes,
    );
  }
  const eocd = [
    ...[0x50, 0x4b, 0x05, 0x06], ...u16(0), ...u16(0), ...u16(names.length), ...u16(names.length),
    ...u32(central.length), ...u32(locals.length), ...u16(0),
  ];
  return new Uint8Array([...locals, ...central, ...eocd]);
}

const XLSX_ENTRIES = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'];

const check = (file: Blob) =>
  checkUploadedFile(file, { allowedTypes: QUOTE_FILE_TYPES, maxBytes: QUOTE_FILE_MAX_BYTES });

/* ----------------------------------------------------------------------------
 * ไฟล์แนบ
 * -------------------------------------------------------------------------- */

describe('ไฟล์แนบใบเสนอราคา', () => {
  it('xlsx จริงผ่าน (ดูสารบัญ ZIP ไม่ใช่นามสกุล)', async () => {
    const file = new File([makeZip(XLSX_ENTRIES)], 'report', { type: 'application/octet-stream' });
    expect(await check(file)).toMatchObject({ ok: true, type: XLSX_TYPE, extension: 'xlsx' });
  });

  it('ZIP ที่ไม่ใช่ Excel (เช่น .docx หรือ zip ทั่วไป) เปลี่ยนชื่อเป็น .xlsx ไม่ผ่าน', async () => {
    const docx = new File([makeZip(['[Content_Types].xml', 'word/document.xml'])], 'a.xlsx');
    expect((await check(docx)).ok).toBe(false);
    const broken = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])], 'b.xlsx');
    expect((await check(broken)).ok).toBe(false);
  });

  it('Excel ที่มีมาโคร (.xlsm เปลี่ยนชื่อเป็น .xlsx) ไม่ผ่าน', async () => {
    const xlsm = new File([makeZip([...XLSX_ENTRIES, 'xl/vbaProject.bin'])], 'macro.xlsx');
    const result = await check(xlsm);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('มาโคร');
  });

  it('.exe เปลี่ยนชื่อเป็น .xlsx / .pdf / .csv ไม่ผ่าน', async () => {
    for (const name of ['virus.xlsx', 'virus.pdf', 'virus.csv', 'virus.png']) {
      expect((await check(new File([new Uint8Array(EXE)], name))).ok).toBe(false);
    }
  });

  it('PDF และรูปผ่านตามชนิดจริง ชื่อไฟล์เดิมไม่มีผล', async () => {
    expect(await check(new File([new Uint8Array(PDF)], 'x.csv'))).toMatchObject({
      ok: true,
      type: 'application/pdf',
      extension: 'pdf',
    });
    expect(await check(new File([new Uint8Array(PNG)], 'x.xlsx'))).toMatchObject({ ok: true, type: 'image/png' });
  });

  it('CSV: นามสกุล .csv + เนื้อเป็นข้อความ (UTF-8 ภาษาไทย) ผ่าน', async () => {
    const csv = new File(['\uFEFFชื่อ,ยอดขาย\nสมชาย,1200\n'], 'sales.CSV', { type: 'text/csv' });
    expect(await check(csv)).toMatchObject({ ok: true, type: 'text/csv', extension: 'csv' });
  });

  it('CSV ภาษาไทยที่ Excel บันทึกแบบ Windows-874 ผ่าน', async () => {
    // "ชื่อ" ใน TIS-620/Windows-874 = ชื่อ → 0xAA 0xD7 0xE8 0xCD
    const bytes = new Uint8Array([0xaa, 0xd7, 0xe8, 0xcd, 0x2c, 0x31, 0x0d, 0x0a]);
    expect(await check(new File([bytes], 'a.csv'))).toMatchObject({ ok: true, type: 'text/csv' });
  });

  it('CSV: ข้อความที่ไม่ใช่ .csv ไม่ผ่าน / ไฟล์ไบนารีตั้งชื่อ .csv ไม่ผ่าน / HTML ตั้งชื่อ .csv ไม่ผ่าน', async () => {
    expect((await check(new File(['a,b\n1,2\n'], 'data.txt'))).ok).toBe(false);
    expect((await check(new File([new Uint8Array([0x61, 0x2c, 0x00, 0x62])], 'nul.csv'))).ok).toBe(false);
    expect((await check(new File([new Uint8Array([0x61, 0x01, 0x62])], 'ctrl.csv'))).ok).toBe(false);
    expect((await check(new File(['<html><script>alert(1)</script>'], 'page.csv'))).ok).toBe(false);
    expect((await check(new File(['  \n  '], 'blank.csv'))).ok).toBe(false);
  });

  it('ไฟล์เกิน 10 MB ไม่ผ่าน', async () => {
    const big = new File([new Uint8Array(PDF), new Uint8Array(QUOTE_FILE_MAX_BYTES)], 'big.pdf');
    const result = await check(big);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('10 MB');
  });

  it('สลิปยังรับเฉพาะรูปเหมือนเดิม (ค่าเริ่มต้นไม่รับ xlsx/csv)', async () => {
    expect((await checkUploadedFile(new File([makeZip(XLSX_ENTRIES)], 'a.xlsx'))).ok).toBe(false);
    expect((await checkUploadedFile(new File(['a,b'], 'a.csv'))).ok).toBe(false);
  });
});

/* ----------------------------------------------------------------------------
 * schema
 * -------------------------------------------------------------------------- */

const NOW = new Date('2026-12-15T20:00:00Z'); // เวลาไทย 16 ธ.ค. 2569 03:00

const validInput = {
  name: ' สมหญิง ใจดี ',
  email: 'Somying@Example.com',
  task: 'รวมไฟล์ยอดขายจาก 5 คนทุกวันจันทร์',
  frequency: 'weekly',
  hours_each: '1.5',
  tool: 'google_sheets',
  deadline: '2026-12-20',
  budget: '',
  consent: 'on',
};

describe('quoteRequestSchema', () => {
  it('ข้อมูลถูกต้องผ่าน แปลงค่าให้พร้อมบันทึก ตัดช่องที่ไม่รู้จักทิ้ง', () => {
    const parsed = quoteRequestSchema(NOW).parse({ ...validInput, status: 'won', admin_note: 'x', ip_hash: 'y' });
    expect(parsed).toEqual({
      name: 'สมหญิง ใจดี',
      email: 'somying@example.com',
      task: 'รวมไฟล์ยอดขายจาก 5 คนทุกวันจันทร์',
      frequency: 'weekly',
      hours_each: 1.5,
      tool: 'google_sheets',
      file: null,
      deadline: '2026-12-20',
      budget: null,
      consent: true,
    });
  });

  it('ไม่ได้เลือกไฟล์ (ไฟล์ว่าง) = null / แนบไฟล์ = Blob / ข้อความแทนไฟล์ = error', () => {
    const schema = quoteRequestSchema(NOW);
    expect(schema.parse({ ...validInput, file: new File([], '') }).file).toBeNull();
    const file = new File([new Uint8Array(PDF)], 'a.pdf');
    expect(schema.parse({ ...validInput, file }).file).toBe(file);
    expect(schema.safeParse({ ...validInput, file: 'C:\\fakepath\\a.pdf' }).success).toBe(false);
    expect(schema.safeParse({ ...validInput, file: [file, file] }).success).toBe(false);
  });

  it('ชั่วโมง: ต้องเป็นตัวเลข > 0 ไม่เกิน 100 ทศนิยมไม่เกิน 2 ตำแหน่ง รับจุลภาคเป็นจุดได้', () => {
    const schema = quoteRequestSchema(NOW);
    expect(schema.parse({ ...validInput, hours_each: '2,5' }).hours_each).toBe(2.5);
    for (const bad of ['', '0', '-1', 'abc', '1.234', '101', '1e3']) {
      expect(schema.safeParse({ ...validInput, hours_each: bad }).success, bad).toBe(false);
    }
  });

  it('วันที่ต้องการ: ตั้งแต่วันนี้ (เวลาไทย) ถึง 1 ปี วันที่ไม่มีจริงไม่ผ่าน', () => {
    const schema = quoteRequestSchema(NOW);
    expect(bangkokDate(NOW)).toBe('2026-12-16');
    expect(schema.safeParse({ ...validInput, deadline: '2026-12-16' }).success).toBe(true);
    for (const bad of ['', '2026-12-15', '2027-12-17', '2027-02-30', '16/12/2026', '2026-12-16T00:00']) {
      expect(schema.safeParse({ ...validInput, deadline: bad }).success, bad).toBe(false);
    }
  });

  it('ตัวเลือกต้องอยู่ในรายการ / ต้องติ๊กยินยอม / งบประมาณไม่เกิน 100 ตัว', () => {
    const schema = quoteRequestSchema(NOW);
    expect(schema.safeParse({ ...validInput, tool: 'notion' }).success).toBe(false);
    expect(schema.safeParse({ ...validInput, frequency: 'yearly' }).success).toBe(false);
    expect(schema.safeParse({ ...validInput, frequency: ['weekly'] }).success).toBe(false);
    const { consent: _consent, ...noConsent } = validInput;
    expect(schema.safeParse(noConsent).success).toBe(false);
    expect(schema.safeParse({ ...validInput, budget: 'ก'.repeat(101) }).success).toBe(false);
    expect(schema.parse({ ...validInput, budget: ' 2,000 บาท ' }).budget).toBe('2,000 บาท');
  });

  it('ช่องบังคับว่างไม่ผ่าน', () => {
    const schema = quoteRequestSchema(NOW);
    for (const field of ['name', 'email', 'task', 'frequency', 'hours_each', 'tool', 'deadline'] as const) {
      expect(schema.safeParse({ ...validInput, [field]: '' }).success, field).toBe(false);
    }
  });
});

/* ----------------------------------------------------------------------------
 * service
 * -------------------------------------------------------------------------- */

function createFakeQuoteRepo(existingByIp = 0) {
  const state = {
    files: new Map<string, { file: Blob; contentType: string }>(),
    quotes: [] as NewQuote[],
    removed: [] as string[],
    failInsert: false,
    since: null as Date | null,
  };
  const repo: QuoteRepository = {
    async countSinceByIp(_ipHash, since) {
      state.since = since;
      return existingByIp;
    },
    async uploadFile(path, file, contentType) {
      state.files.set(path, { file, contentType });
    },
    async removeFile(path) {
      state.removed.push(path);
      state.files.delete(path);
    },
    async insertQuote(quote) {
      if (state.failInsert) throw new Error('db down');
      state.quotes.push(quote);
    },
  };
  return { repo, state };
}

const IP_HASH = 'a'.repeat(64);

function parsedInput(extra: Record<string, unknown> = {}) {
  return { ...quoteRequestSchema(NOW).parse({ ...validInput, ...extra }), ipHash: IP_HASH };
}

describe('submitQuote', () => {
  it('ไม่มีไฟล์แนบ: บันทึกคำขอ ความถี่เก็บเป็นข้อความไทย ไม่มีการอัปโหลด', async () => {
    const { repo, state } = createFakeQuoteRepo();
    expect(await submitQuote(repo, parsedInput(), NOW)).toEqual({ ok: true });
    expect(state.files.size).toBe(0);
    expect(state.quotes).toEqual([
      {
        name: 'สมหญิง ใจดี',
        email: 'somying@example.com',
        task: 'รวมไฟล์ยอดขายจาก 5 คนทุกวันจันทร์',
        frequency: 'ทุกสัปดาห์',
        hoursEach: 1.5,
        tool: 'google_sheets',
        filePath: null,
        deadline: '2026-12-20',
        budget: null,
        ipHash: IP_HASH,
      },
    ]);
    expect(state.since?.toISOString()).toBe('2026-12-14T20:00:00.000Z');
  });

  it('แนบไฟล์: ชื่อสุ่มตามชนิดจริง เก็บ path ในคำขอ ไม่ใช้ชื่อไฟล์จากลูกค้า', async () => {
    const { repo, state } = createFakeQuoteRepo();
    const file = new File([makeZip(XLSX_ENTRIES)], '../../ข้อมูลบริษัท.xlsx');
    expect(await submitQuote(repo, parsedInput({ file }), NOW)).toEqual({ ok: true });
    const [path] = [...state.files.keys()];
    expect(path).toMatch(/^2026\/12\/[0-9a-f-]{36}\.xlsx$/);
    expect(state.files.get(path)?.contentType).toBe(XLSX_TYPE);
    expect(state.quotes[0].filePath).toBe(path);
  });

  it('ไฟล์ผิดชนิด: ตอบ error ที่ช่อง file ไม่อัปโหลด ไม่บันทึก', async () => {
    const { repo, state } = createFakeQuoteRepo();
    const result = await submitQuote(repo, parsedInput({ file: new File([new Uint8Array(EXE)], 'a.jpg') }), NOW);
    expect(result).toMatchObject({ ok: false, reason: 'field', field: 'file' });
    expect(state.files.size).toBe(0);
    expect(state.quotes).toHaveLength(0);
  });

  it('ส่งครบ 5 ครั้งใน 24 ชั่วโมงจากเครือข่ายเดียวกัน: ปฏิเสธก่อนอัปโหลดไฟล์', async () => {
    const { repo, state } = createFakeQuoteRepo(5);
    const file = new File([new Uint8Array(PDF)], 'a.pdf');
    expect(await submitQuote(repo, parsedInput({ file }), NOW)).toEqual({ ok: false, reason: 'limit' });
    expect(state.files.size).toBe(0);
    expect(state.quotes).toHaveLength(0);
  });

  it('บันทึกฐานข้อมูลไม่สำเร็จ: ลบไฟล์ที่เพิ่งอัปโหลดทิ้ง แล้วโยน error ต่อ', async () => {
    const { repo, state } = createFakeQuoteRepo();
    state.failInsert = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = new File([new Uint8Array(PDF)], 'a.pdf');
    await expect(submitQuote(repo, parsedInput({ file }), NOW)).rejects.toThrow('db down');
    expect(state.removed).toHaveLength(1);
    expect(state.files.size).toBe(0);
  });
});

/* ----------------------------------------------------------------------------
 * guardForm + schema กับฟอร์ม multipart จริง
 * -------------------------------------------------------------------------- */

describe('POST /api/quotes ผ่าน guardForm', () => {
  const SITE = 'https://shop.example';
  const config: SecurityConfig = {
    siteOrigin: SITE,
    turnstileSecret: 'live-secret-for-tests',
    ipHashSalt: 'salt-for-tests',
    isDev: false,
  };
  const fetchImpl = vi.fn(async () =>
    Response.json({ success: true, hostname: 'shop.example', action: 'quote', 'error-codes': [] }),
  );
  const allowAll = { limit: async () => ({ success: true }) };

  function request(form: FormData) {
    return new Request(`${SITE}/api/quotes`, {
      method: 'POST',
      headers: { Origin: SITE, 'CF-Connecting-IP': '203.0.113.9' },
      body: form,
    });
  }

  function baseForm() {
    const form = new FormData();
    for (const [k, v] of Object.entries({ ...validInput, deadline: bangkokDate(new Date()) })) form.append(k, v);
    form.append('cf-turnstile-response', 'token-ok');
    return form;
  }

  it('ฟอร์ม multipart พร้อมไฟล์: ไฟล์ส่งถึง schema เป็น Blob', async () => {
    const form = baseForm();
    form.append('file', new File([makeZip(XLSX_ENTRIES)], 'a.xlsx', { type: XLSX_TYPE }));
    const result = await guardForm(request(form), quoteRequestSchema(), allowAll, {
      config,
      fetchImpl,
      turnstileAction: 'quote',
      maxBodyBytes: QUOTE_FILE_MAX_BYTES + 64 * 1024,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.file).toBeInstanceOf(Blob);
  });

  it('ไม่ได้เลือกไฟล์ (เบราว์เซอร์ส่งไฟล์ว่าง): ผ่าน file = null', async () => {
    const form = baseForm();
    form.append('file', new File([], ''), '');
    const result = await guardForm(request(form), quoteRequestSchema(), allowAll, {
      config,
      fetchImpl,
      turnstileAction: 'quote',
      maxBodyBytes: QUOTE_FILE_MAX_BYTES + 64 * 1024,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.file).toBeNull();
  });

  it('คำขอใหญ่เกิน 10 MB + ส่วนเผื่อ: ตอบ 400', async () => {
    const form = baseForm();
    form.append('file', new File([new Uint8Array(PDF), new Uint8Array(QUOTE_FILE_MAX_BYTES + 100 * 1024)], 'big.pdf'));
    const result = await guardForm(request(form), quoteRequestSchema(), allowAll, {
      config,
      fetchImpl,
      turnstileAction: 'quote',
      maxBodyBytes: QUOTE_FILE_MAX_BYTES + 64 * 1024,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(400);
  });
});
