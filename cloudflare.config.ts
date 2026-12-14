import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from '@astrojs/cloudflare/entrypoints/server' with { type: 'cf-worker' };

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
		},
		observability: {
			enabled: true,
		},
	},
});
