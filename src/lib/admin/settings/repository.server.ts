/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (อ่านค่าที่ไม่สาธารณะ เช่น ลิงก์ของฟรี)
 * ============================================================================
 *
 * อ่าน/แก้ตาราง settings ด้วย session ของแอดมินเอง (RLS: แก้ได้เฉพาะ is_admin()) ไม่ใช้ service_role
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAdminAction } from '../audit.server';
import { SETTING_IS_PUBLIC, SETTING_KEYS, type SettingKey } from './schemas';
import type { SettingsRepository } from './service';

class SettingsStoreError extends Error {
  constructor(where: string, error: unknown) {
    const e = (error ?? {}) as { code?: unknown; message?: unknown };
    super(`admin settings ${where}: ${[e.code, e.message].filter((part) => typeof part === 'string').join(' ')}`);
    this.name = 'SettingsStoreError';
  }
}

export function createSettingsRepository(supabase: SupabaseClient): SettingsRepository {
  return {
    async getAll() {
      const { data, error } = await supabase.from('settings').select('key, value').in('key', [...SETTING_KEYS]);
      if (error) throw new SettingsStoreError('read', error);
      const out: Partial<Record<SettingKey, unknown>> = {};
      for (const row of (data ?? []) as { key: SettingKey; value: unknown }[]) out[row.key] = row.value;
      return out;
    },

    async write(key, value) {
      const { data, error } = await supabase.from('settings').update({ value }).eq('key', key).select('key');
      if (error) throw new SettingsStoreError(`update ${key}`, error);
      if ((data ?? []).length > 0) return;
      // ยังไม่มีแถว (ไม่ควรเกิด เพราะ migration ใส่ค่าเริ่มต้นไว้) สร้างใหม่ด้วย is_public ที่ถูกต้อง
      const inserted = await supabase.from('settings').insert({ key, value, is_public: SETTING_IS_PUBLIC[key] });
      if (inserted.error) throw new SettingsStoreError(`insert ${key}`, inserted.error);
    },

    audit(detail) {
      return recordAdminAction(supabase, 'admin.settings.update', detail, { table: 'settings' });
    },
  };
}
