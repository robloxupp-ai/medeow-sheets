/**
 * บันทึกค่าตั้งค่าร้าน (โค้ดล้วน ทดสอบได้ใน tests/admin/settings.test.ts)
 * - บันทึกเฉพาะค่าที่เปลี่ยน
 * - audit_log เก็บค่าเก่า → ค่าใหม่ ยกเว้นลิงก์ของฟรี (free_template_url) เก็บแค่ว่ามีการเปลี่ยน
 */
import { buildChanges, type JsonValue } from '../audit-diff';
import { SECRET_SETTING_KEYS, SETTING_KEYS, type SettingKey, type ShopSettings, type SettingsFormInput } from './schemas';

export interface SettingsRepository {
  /** ค่าปัจจุบันของทุก key (key ที่ยังไม่มีแถว = ไม่อยู่ใน object) */
  getAll(): Promise<Partial<Record<SettingKey, unknown>>>;
  /** เขียนค่าใหม่ (มีแถวแล้ว = update, ยังไม่มี = insert) */
  write(key: SettingKey, value: JsonValue): Promise<void>;
  audit(detail: Record<string, JsonValue>): Promise<void>;
}

/** ค่าเริ่มต้นตอนยังไม่มีแถว / ค่าในฐานข้อมูลผิดชนิด (ตรงกับ migration) */
export const SETTING_DEFAULTS: ShopSettings = {
  shop_open: false,
  announcement: '',
  delivery_promise: '24 ชั่วโมง',
  order_expiry_hours: 24,
  slip_retention_days: 90,
  quote_file_retention_days: 180,
  free_template_url: '',
};

/** แปลงค่าจากฐานข้อมูลเป็นชนิดที่ถูกต้อง ค่าผิดชนิดใช้ค่าเริ่มต้น */
export function toShopSettings(raw: Partial<Record<SettingKey, unknown>>): ShopSettings {
  const pick = <K extends SettingKey>(key: K, check: (v: unknown) => boolean): ShopSettings[K] =>
    (check(raw[key]) ? raw[key] : SETTING_DEFAULTS[key]) as ShopSettings[K];
  const isString = (v: unknown) => typeof v === 'string';
  const isInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v);
  return {
    shop_open: pick('shop_open', (v) => typeof v === 'boolean'),
    announcement: pick('announcement', isString),
    delivery_promise: pick('delivery_promise', isString),
    order_expiry_hours: pick('order_expiry_hours', isInt),
    slip_retention_days: pick('slip_retention_days', isInt),
    quote_file_retention_days: pick('quote_file_retention_days', isInt),
    free_template_url: pick('free_template_url', isString),
  };
}

export type SaveSettingsResult = { ok: true; changedKeys: SettingKey[]; auditFailed: boolean };

export async function saveSettings(repo: SettingsRepository, input: SettingsFormInput): Promise<SaveSettingsResult> {
  const raw = await repo.getAll();
  const next: ShopSettings = {
    shop_open: input.shop_open,
    announcement: input.announcement,
    delivery_promise: input.delivery_promise,
    order_expiry_hours: input.order_expiry_hours,
    slip_retention_days: input.slip_retention_days,
    quote_file_retention_days: input.quote_file_retention_days,
    free_template_url: input.free_template_url,
  };

  // เทียบกับค่าดิบในฐานข้อมูล (key ที่ยังไม่มีแถว หรือชนิดผิด ก็เขียนใหม่)
  const changedKeys = SETTING_KEYS.filter((key) => JSON.stringify(raw[key] ?? null) !== JSON.stringify(next[key]));
  if (changedKeys.length === 0) return { ok: true, changedKeys, auditFailed: false };

  for (const key of changedKeys) await repo.write(key, next[key]);

  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const key of changedKeys) {
    before[key] = raw[key] ?? null;
    after[key] = next[key];
  }
  const changes = buildChanges(before, after, SECRET_SETTING_KEYS as ReadonlySet<string>);

  let auditFailed = true;
  for (let attempt = 0; attempt < 2 && auditFailed; attempt += 1) {
    try {
      await repo.audit({ changes });
      auditFailed = false;
    } catch (error) {
      console.error('[admin/settings] audit failed:', error instanceof Error ? error.message : error);
    }
  }
  return { ok: true, changedKeys, auditFailed };
}
