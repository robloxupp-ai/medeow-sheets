/**
 * จำกัดจำนวนครั้งต่อ IP ด้วย Rate Limiting binding ของ Cloudflare Workers
 *
 * เอกสาร: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 * ข้อควรรู้ (จากเอกสาร ธ.ค. 2569):
 * - period ตั้งได้แค่ 10 หรือ 60 วินาที
 * - นับแยกตามจุดให้บริการ (Cloudflare location) และอัปเดตแบบ eventual consistency
 *   ตัวเลขจึงเป็น "ค่าประมาณ" คำขออาจหลุดเกินได้เล็กน้อย ใช้กันสแปม/บอท ไม่ใช่โควตาแม่นยำ
 * - เอกสาร Cloudflare ไม่แนะนำให้ใช้ IP เป็น key เพราะหลายคนอาจใช้ IP เดียวกัน (เน็ตมือถือ, VPN)
 *   แต่ร้านไม่มีบัญชีลูกค้า จึงไม่มีตัวระบุอื่น ตั้งค่าเผื่อไว้แล้ว (5 ครั้ง/นาทีสำหรับคนจริงถือว่าเยอะ)
 *
 * ค่าจริงของแต่ละตัวประกาศใน cloudflare.config.ts (ต้องตรงกับ LIMITS ด้านล่าง)
 */

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export type LimiterName = 'FORM_LIMITER' | 'LOOKUP_LIMITER' | 'ADMIN_LIMITER';

export interface LimitRule {
  /** จำนวนครั้งสูงสุดต่อช่วงเวลา */
  limit: number;
  /** ช่วงเวลา (วินาที) Cloudflare รองรับแค่ 10 หรือ 60 */
  period: 10 | 60;
}

/** ต้องตรงกับ cloudflare.config.ts (ใช้กับตัวสำรองในเครื่องและเทสต์) */
export const LIMITS: Readonly<Record<LimiterName, LimitRule>> = {
  /** ส่งฟอร์ม (สั่งซื้อ, ขอใบเสนอราคา, ของฟรี) */
  FORM_LIMITER: { limit: 5, period: 60 },
  /** เช็กสถานะออร์เดอร์ */
  LOOKUP_LIMITER: { limit: 10, period: 60 },
  /** API หลังบ้าน */
  ADMIN_LIMITER: { limit: 30, period: 60 },
};

/**
 * ตัวนับในหน่วยความจำ (fixed window) ใช้ตอนพัฒนาในเครื่องเท่านั้น
 * บนเว็บจริงห้ามใช้: Worker มีหลายตัวและเริ่มใหม่ได้ตลอด ตัวนับจะไม่ตรง
 */
export function createMemoryLimiter(rule: LimitRule, now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  const periodMs = rule.period * 1000;

  return {
    async limit({ key }) {
      const t = now();
      // ล้างรายการเก่าเป็นครั้งคราว ไม่ให้หน่วยความจำโตเรื่อยๆ
      if (windows.size > 10_000) {
        for (const [k, w] of windows) if (t - w.start >= periodMs) windows.delete(k);
      }
      const current = windows.get(key);
      if (!current || t - current.start >= periodMs) {
        windows.set(key, { start: t, count: 1 });
        return { success: true };
      }
      if (current.count >= rule.limit) return { success: false };
      current.count += 1;
      return { success: true };
    },
  };
}

function isRateLimiter(value: unknown): value is RateLimiter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { limit?: unknown }).limit === 'function'
  );
}

const devFallbacks = new Map<LimiterName, RateLimiter>();

/**
 * คืน binding จริงถ้ามี
 * - ไม่มี binding + กำลังพัฒนาในเครื่อง (dev) → ใช้ตัวนับในหน่วยความจำแทน
 * - ไม่มี binding บนเว็บจริง → คืน null (guard จะปฏิเสธคำขอ = fail closed)
 */
export function resolveLimiter(
  name: LimiterName,
  binding: unknown,
  isDev: boolean,
): RateLimiter | null {
  if (isRateLimiter(binding)) return binding;
  if (!isDev) return null;

  let fallback = devFallbacks.get(name);
  if (!fallback) {
    console.warn(`[rate-limit] ไม่พบ binding ${name} ใช้ตัวนับในหน่วยความจำแทน (เฉพาะตอนพัฒนา)`);
    fallback = createMemoryLimiter(LIMITS[name]);
    devFallbacks.set(name, fallback);
  }
  return fallback;
}
