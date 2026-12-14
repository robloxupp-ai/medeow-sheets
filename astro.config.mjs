// @ts-check
import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';

import tailwindcss from '@tailwindcss/vite';
import cloudflare from '@astrojs/cloudflare';

import securityHeaders from './integrations/security-headers.ts';

// อ่านเฉพาะค่าสาธารณะ (PUBLIC_*) จาก .env หรือตัวแปรตอน build เพื่อใส่โดเมน Supabase ใน CSP
const { PUBLIC_SUPABASE_URL } = loadEnv(process.env.NODE_ENV ?? 'production', process.cwd(), 'PUBLIC_');

// https://astro.build/config
export default defineConfig({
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

  integrations: [securityHeaders({ supabaseUrl: PUBLIC_SUPABASE_URL })],

  vite: {
    plugins: [tailwindcss()],
  },
});
