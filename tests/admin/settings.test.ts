import { describe, expect, it } from 'vitest';
import { settingsFormSchema } from '../../src/lib/admin/settings/schemas';
import { saveSettings, toShopSettings, type SettingsRepository } from '../../src/lib/admin/settings/service';
import { fieldErrorsByPath } from '../../src/lib/admin/form-fields';
import type { JsonValue } from '../../src/lib/admin/audit-diff';

const base = {
  shop_open: 'on',
  announcement: '',
  delivery_promise: '24 ชั่วโมง',
  order_expiry_hours: '24',
  slip_retention_days: '90',
  quote_file_retention_days: '180',
  free_template_url: '',
  confirm: 'yes',
};

describe('schema ตั้งค่าร้าน', () => {
  it('ค่าปกติผ่าน และแปลงชนิด', () => {
    const r = settingsFormSchema.safeParse(base);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toMatchObject({ shop_open: true, order_expiry_hours: 24, slip_retention_days: 90 });
  });

  it('ไม่ติ๊ก = ปิดรับออร์เดอร์', () => {
    const { shop_open: _drop, ...rest } = base;
    const r = settingsFormSchema.safeParse(rest);
    expect(r.success && r.data.shop_open).toBe(false);
  });

  it.each([
    [{ order_expiry_hours: '0' }, 'order_expiry_hours'],
    [{ order_expiry_hours: '721' }, 'order_expiry_hours'],
    [{ order_expiry_hours: '1.5' }, 'order_expiry_hours'],
    [{ slip_retention_days: '3651' }, 'slip_retention_days'],
    [{ quote_file_retention_days: 'abc' }, 'quote_file_retention_days'],
    [{ announcement: 'ก'.repeat(301) }, 'announcement'],
    [{ delivery_promise: '' }, 'delivery_promise'],
    [{ free_template_url: 'https://evil.com/x' }, 'free_template_url'],
    [{ free_template_url: 'https://docs.google.com.evil.com/x' }, 'free_template_url'],
    [{ shop_open: 'maybe' }, 'shop_open'],
    [{ confirm: 'no' }, 'confirm'],
  ])('ปฏิเสธ %j', (extra, field) => {
    const r = settingsFormSchema.safeParse({ ...base, ...extra });
    expect(r.success).toBe(false);
    if (!r.success) expect(Object.keys(fieldErrorsByPath(r.error))).toContain(field);
  });

  it('ลิงก์ของฟรี docs.google.com ผ่าน', () => {
    const r = settingsFormSchema.safeParse({ ...base, free_template_url: 'https://docs.google.com/spreadsheets/d/x/copy' });
    expect(r.success).toBe(true);
  });
});

function fakeRepo(initial: Record<string, unknown>) {
  const values: Record<string, unknown> = { ...initial };
  const writes: string[] = [];
  const audits: Record<string, JsonValue>[] = [];
  const repo: SettingsRepository = {
    async getAll() {
      return { ...values };
    },
    async write(key, value) {
      writes.push(key);
      values[key] = value;
    },
    async audit(detail) {
      audits.push(detail);
    },
  };
  return { repo, values, writes, audits };
}

const current = {
  shop_open: true,
  announcement: '',
  delivery_promise: '24 ชั่วโมง',
  order_expiry_hours: 24,
  slip_retention_days: 90,
  quote_file_retention_days: 180,
  free_template_url: '',
};

describe('บันทึกตั้งค่า', () => {
  it('บันทึกเฉพาะค่าที่เปลี่ยน + audit ค่าเก่า → ใหม่', async () => {
    const { repo, writes, audits } = fakeRepo(current);
    const input = settingsFormSchema.parse({ ...base, shop_open: undefined, announcement: 'หยุดส่งไฟล์ 1 ม.ค.' });
    const result = await saveSettings(repo, input);
    expect(result.changedKeys.sort()).toEqual(['announcement', 'shop_open']);
    expect(writes.sort()).toEqual(['announcement', 'shop_open']);
    expect(audits[0]).toEqual({
      changes: {
        shop_open: { old: true, new: false },
        announcement: { old: '', new: 'หยุดส่งไฟล์ 1 ม.ค.' },
      },
    });
  });

  it('ลิงก์ของฟรี: audit เก็บแค่ว่ามีการเปลี่ยน', async () => {
    const { repo, audits } = fakeRepo(current);
    const link = 'https://docs.google.com/spreadsheets/d/SECRETID/copy';
    await saveSettings(repo, settingsFormSchema.parse({ ...base, free_template_url: link }));
    expect(audits[0]).toEqual({ changes: { free_template_url: { changed: true } } });
    expect(JSON.stringify(audits)).not.toContain('SECRETID');
  });

  it('ไม่มีอะไรเปลี่ยน = ไม่เขียน ไม่ audit', async () => {
    const { repo, writes, audits } = fakeRepo(current);
    const result = await saveSettings(repo, settingsFormSchema.parse(base));
    expect(result.changedKeys).toEqual([]);
    expect(writes).toEqual([]);
    expect(audits).toEqual([]);
  });

  it('ค่าในฐานข้อมูลผิดชนิด ใช้ค่าเริ่มต้นตอนแสดงผล', () => {
    expect(toShopSettings({ shop_open: 'yes', order_expiry_hours: '24' })).toMatchObject({
      shop_open: false,
      order_expiry_hours: 24,
    });
  });
});
