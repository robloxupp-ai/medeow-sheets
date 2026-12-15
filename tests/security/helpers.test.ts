import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  checkUploadedFile,
  detectFileType,
  randomFileName,
} from '../../src/lib/security/files';
import { createMemoryLimiter, resolveLimiter } from '../../src/lib/security/rate-limit';
import {
  cleanMultiLine,
  cleanSingleLine,
  consentSchema,
  dateTimeSchema,
  emailSchema,
  longTextSchema,
  nameSchema,
  parseDateTime,
} from '../../src/lib/security/validate';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37];

describe('validate', () => {
  it('ตัดอักขระควบคุมและอักขระที่มองไม่เห็นออก', () => {
    expect(cleanSingleLine('  สม\u200Bชาย\u0000 \u202Eใจดี\uFEFF  ')).toBe('สมชาย ใจดี');
    expect(cleanSingleLine('บรรทัด1\r\nบรรทัด2')).toBe('บรรทัด1 บรรทัด2');
    expect(cleanMultiLine('บรรทัด1\r\nบรรทัด2\u0007')).toBe('บรรทัด1\nบรรทัด2');
  });

  it('ชื่อ: ตัดช่องว่าง, ว่างไม่ได้, ไม่เกิน 100 ตัว', () => {
    expect(nameSchema.parse('  มานี  ')).toBe('มานี');
    expect(nameSchema.safeParse('   ').success).toBe(false);
    expect(nameSchema.safeParse('\u200B\u200B').success).toBe(false);
    expect(nameSchema.safeParse('a'.repeat(100)).success).toBe(true);
    expect(nameSchema.safeParse('a'.repeat(101)).success).toBe(false);
  });

  it('อีเมล: แปลงเป็นตัวเล็ก ตรวจรูปแบบ ไม่เกิน 254 ตัว', () => {
    expect(emailSchema.parse(' Name@Example.COM ')).toBe('name@example.com');
    expect(emailSchema.safeParse('name@').success).toBe(false);
    expect(emailSchema.safeParse('ไม่ใช่อีเมล').success).toBe(false);
    expect(emailSchema.safeParse(`${'a'.repeat(64)}@${'b'.repeat(186)}.com`).success).toBe(false);
  });

  it('ข้อความยาว: ไม่เกิน 2000 ตัว, ไม่บังคับกรอกได้', () => {
    expect(longTextSchema().safeParse('a'.repeat(2000)).success).toBe(true);
    expect(longTextSchema().safeParse('a'.repeat(2001)).success).toBe(false);
    expect(longTextSchema({ required: false }).parse(undefined)).toBe('');
  });

  it('วันเวลา: รับ date / datetime-local / ISO ถือเป็นเวลาไทยถ้าไม่ระบุเขตเวลา', () => {
    expect(parseDateTime('2026-12-15T09:30')?.toISOString()).toBe('2026-12-15T02:30:00.000Z');
    expect(parseDateTime('2026-12-15')?.toISOString()).toBe('2026-12-14T17:00:00.000Z');
    expect(parseDateTime('2026-12-15T09:30:00Z')?.toISOString()).toBe('2026-12-15T09:30:00.000Z');
    expect(parseDateTime('2026-02-31')).toBeNull();
    expect(parseDateTime('15/12/2026')).toBeNull();
    const schema = dateTimeSchema({ min: new Date('2026-01-01T00:00:00Z') });
    expect(schema.safeParse('2025-12-31').success).toBe(false);
    expect(schema.parse('2026-12-15T09:30')).toBeInstanceOf(Date);
  });

  it('checkbox ยินยอม: ต้องติ๊ก', () => {
    expect(consentSchema.parse('on')).toBe(true);
    expect(consentSchema.safeParse(undefined).success).toBe(false);
    expect(consentSchema.safeParse('off').success).toBe(false);
  });

  it('ชนิดผิด (ตัวเลข, object, array, ไฟล์) ไม่ถูกแปลงเป็นข้อความแล้วผ่าน', () => {
    for (const value of [123, { a: 1 }, ['a', 'b'], new Blob(['x']), true]) {
      const n = nameSchema.safeParse(value);
      expect(n.success).toBe(false);
      if (!n.success) expect(n.error.issues[0].message).toBe('รูปแบบข้อมูลไม่ถูกต้อง');
      expect(emailSchema.safeParse(value).success).toBe(false);
      expect(longTextSchema({ required: false }).safeParse(value).success).toBe(false);
      expect(dateTimeSchema().safeParse(value).success).toBe(false);
    }
  });

  it('ใช้ใน z.object ได้', () => {
    const schema = z.object({ name: nameSchema, email: emailSchema });
    expect(schema.parse({ name: ' A ', email: 'A@B.CO' })).toEqual({ name: 'A', email: 'a@b.co' });
  });
});

describe('files', () => {
  it('ดูชนิดไฟล์จากไบต์แรก', () => {
    expect(detectFileType(new Uint8Array(PNG))).toBe('image/png');
    expect(detectFileType(new Uint8Array(JPEG))).toBe('image/jpeg');
    expect(detectFileType(new Uint8Array(WEBP))).toBe('image/webp');
    expect(detectFileType(new Uint8Array(PDF))).toBe('application/pdf');
    expect(detectFileType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBeNull();
    expect(detectFileType(new Uint8Array([0xff]))).toBeNull();
  });

  it('รูปจริงผ่าน', async () => {
    const file = new File([new Uint8Array(PNG)], 'whatever.txt', { type: 'text/plain' });
    expect(await checkUploadedFile(file)).toMatchObject({ ok: true, type: 'image/png', extension: 'png' });
  });

  it('ไฟล์ปลอม: เปลี่ยนนามสกุลเป็น .jpg ก็ไม่ผ่าน', async () => {
    const html = new File(['<script>alert(1)</script>'], 'slip.jpg', { type: 'image/jpeg' });
    expect((await checkUploadedFile(html)).ok).toBe(false);
  });

  it('PDF ไม่ผ่านถ้ารับเฉพาะรูป แต่ผ่านถ้าอนุญาต', async () => {
    const pdf = new File([new Uint8Array(PDF)], 'a.pdf');
    expect((await checkUploadedFile(pdf)).ok).toBe(false);
    expect((await checkUploadedFile(pdf, { allowedTypes: ['application/pdf'] })).ok).toBe(true);
  });

  it('ไฟล์ใหญ่เกินกำหนด / ไฟล์ว่าง / ไม่ใช่ไฟล์ → ไม่ผ่าน', async () => {
    const big = new File([new Uint8Array(PNG), new Uint8Array(5 * 1024 * 1024)], 'big.png');
    expect(await checkUploadedFile(big)).toMatchObject({ ok: false });
    expect((await checkUploadedFile(new File([], 'empty.png'))).ok).toBe(false);
    expect((await checkUploadedFile('not a file')).ok).toBe(false);
  });

  it('ชื่อไฟล์สุ่ม ไม่มีชื่อจากลูกค้า และไม่ซ้ำกัน', () => {
    const a = randomFileName('image/png', new Date('2026-12-15T00:00:00Z'));
    const b = randomFileName('image/png', new Date('2026-12-15T00:00:00Z'));
    expect(a).toMatch(/^2026\/12\/[0-9a-f-]{36}\.png$/);
    expect(a).not.toBe(b);
  });
});

describe('rate-limit', () => {
  it('ตัวนับในหน่วยความจำ: เกินแล้วปฏิเสธ หมดช่วงเวลาแล้วนับใหม่', async () => {
    let now = 0;
    const limiter = createMemoryLimiter({ limit: 2, period: 10 }, () => now);
    expect((await limiter.limit({ key: 'a' })).success).toBe(true);
    expect((await limiter.limit({ key: 'a' })).success).toBe(true);
    expect((await limiter.limit({ key: 'a' })).success).toBe(false);
    expect((await limiter.limit({ key: 'b' })).success).toBe(true);
    now = 10_000;
    expect((await limiter.limit({ key: 'a' })).success).toBe(true);
  });

  it('ใช้ binding จริงถ้ามี / ตัวสำรองเฉพาะตอน dev / บนเว็บจริงไม่มี binding = null', () => {
    const binding = { limit: async () => ({ success: true }) };
    expect(resolveLimiter('FORM_LIMITER', binding, false)).toBe(binding);
    expect(resolveLimiter('FORM_LIMITER', undefined, false)).toBeNull();
    expect(resolveLimiter('FORM_LIMITER', undefined, true)).not.toBeNull();
  });
});
