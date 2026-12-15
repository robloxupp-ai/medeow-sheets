// @ts-check
import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';

import tailwindcss from '@tailwindcss/vite';
import cloudflare from '@astrojs/cloudflare';

import securityHeaders from './integrations/security-headers.ts';
import serverOnlyGuard from './integrations/server-only-guard.ts';

// อ่านเฉพาะค่าสาธารณะ (PUBLIC_*) จาก .env หรือตัวแปรตอน build เพื่อใส่โดเมน Supabase ใน CSP
const mode = process.env.NODE_ENV ?? 'production';
const { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } = loadEnv(mode, process.cwd(), 'PUBLIC_');
// ค่าลับตัวนี้อ่านมา "เพื่อค้นหาว่าไม่หลุดไปในไฟล์ฝั่งเบราว์เซอร์" เท่านั้น ไม่ถูกส่งต่อไปที่ไหน
// (บน Cloudflare ไม่มีค่านี้ตอน build ก็ไม่เป็นไร ตัวตรวจจะค้นแค่คำว่า service_role)
const { SUPABASE_SERVICE_ROLE_KEY } = loadEnv(mode, process.cwd(), 'SUPABASE_SERVICE_ROLE_KEY');
// ที่อยู่เว็บจริง (ค่าสาธารณะ) ฝังตอน build เป็น import.meta.env.SITE ใช้ตรวจ Origin ของฟอร์ม (กัน CSRF)
// บน Cloudflare ใส่เป็น Build variable ชื่อ SITE_URL
const { SITE_URL } = loadEnv(mode, process.cwd(), 'SITE_URL');

// https://astro.build/config
export default defineConfig({
  site: SITE_URL?.trim() || undefined,

  // output เริ่มต้น 'static' = ทุกหน้า prerender เป็นไฟล์นิ่ง
  // หน้าที่ต้องทำงานฝั่งเซิร์ฟเวอร์ให้ใส่ `export const prerender = false` ในไฟล์นั้นเอง
  output: 'static',

  adapter: cloudflare({
    // ย่อรูปตอน build ไม่ต้องใช้ Cloudflare Images binding
    imageService: 'compile',
  }),

  // ไม่ใช้ session ของ Astro (หลังบ้านใช้ล็อกอินของ Supabase) จึงไม่ต้องสร้าง KV
  session: false,

  build: {
    // ไม่ฝัง CSS แบบ inline เพื่อให้ CSP ไม่ต้องเปิด 'unsafe-inline'
    inlineStylesheets: 'never',
  },

  integrations: [
    securityHeaders({ supabaseUrl: PUBLIC_SUPABASE_URL }),
    serverOnlyGuard({ anonKey: PUBLIC_SUPABASE_ANON_KEY, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }),
  ],

  vite: {
    plugins: [tailwindcss()],
    build: {
      // ห้ามฝังไฟล์เล็กแบบ inline: Astro ฝังสคริปต์ <script> ที่เล็กกว่าค่านี้ลงใน HTML ตรงๆ
      // ซึ่ง CSP (script-src 'self') จะบล็อก ตั้ง 0 = สคริปต์/ฟอนต์/รูปแยกเป็นไฟล์เสมอ
      assetsInlineLimit: 0,
    },
  },
});
