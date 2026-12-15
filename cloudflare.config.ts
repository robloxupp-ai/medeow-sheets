import { bindings, defineConfig, triggers } from 'cf/config';
// จุดเริ่มของเราเอง: ส่งคำขอเว็บให้ Astro + มี scheduled() สำหรับ Cron (ดู src/worker.ts)
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		name: "medeow-sheets",
		compatibilityDate: "2026-12-08",
		compatibilityFlags: ['global_fetch_strictly_public'],
		entrypoint,
		env: {
			ASSETS: bindings.assets(),
			// ค่าลับ: ใส่ค่าจริงเป็น Secret ของ Worker บน Cloudflare (ในเครื่องอ่านจากไฟล์ .env)
			// ใช้ได้เฉพาะ src/lib/supabase/service.server.ts เท่านั้น
			SUPABASE_SERVICE_ROLE_KEY: bindings.secret(),
			// ชุดป้องกันฟอร์ม (src/lib/security/) ต้องใส่ทั้งสองค่าใน Cloudflare ก่อน push ไม่งั้น deploy ล้ม
			TURNSTILE_SECRET_KEY: bindings.secret(),
			IP_HASH_SALT: bindings.secret(),
			// เลขพร้อมเพย์ที่ใช้สร้าง QR (src/lib/orders/promptpay.server.ts) ต้องใส่ใน Cloudflare ก่อน push
			PROMPTPAY_ID: bindings.secret(),
			// เซ็นลิงก์ยกเลิกรับข่าวสาร (src/lib/unsubscribe.ts) ต้องใส่ใน Cloudflare ก่อน push
			UNSUBSCRIBE_SECRET: bindings.secret(),

			// จำกัดจำนวนครั้งต่อ IP (period ได้แค่ 10 หรือ 60 วินาที นับแยกตามจุดให้บริการ = ค่าประมาณ)
			// namespace คือเลขที่เราตั้งเอง ห้ามซ้ำกันในบัญชี Cloudflare (ซ้ำ = ใช้ตัวนับร่วมกัน)
			// ถ้าแก้ตัวเลข ให้แก้ LIMITS ใน src/lib/security/rate-limit.ts ให้ตรงกันด้วย
			FORM_LIMITER: bindings.rateLimit({ namespace: '1001', simple: { limit: 5, period: 60 } }),
			LOOKUP_LIMITER: bindings.rateLimit({ namespace: '1002', simple: { limit: 10, period: 60 } }),
			ADMIN_LIMITER: bindings.rateLimit({ namespace: '1003', simple: { limit: 30, period: 60 } }),
		},
		// ทุกต้นชั่วโมง (เวลา UTC): ยกเลิกออร์เดอร์รอโอนที่เกิน order_expiry_hours (src/worker.ts)
		triggers: [triggers.scheduled({ schedule: '0 * * * *' })],
		observability: {
			enabled: true,
		},
	},
});
