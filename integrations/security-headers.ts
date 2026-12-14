import { readFile, writeFile } from 'node:fs/promises';
import type { AstroIntegration } from 'astro';
import { renderHeadersFile } from '../src/lib/security-headers';

/**
 * เขียนไฟล์ _headers ลงโฟลเดอร์ไฟล์นิ่งตอน build
 * Cloudflare ใช้ไฟล์นี้ใส่ header ให้ไฟล์นิ่ง (หน้าที่ prerender, CSS, รูป)
 * ส่วนหน้าที่ทำงานฝั่งเซิร์ฟเวอร์ได้ header จาก src/middleware.ts
 *
 * ทำใน astro:build:generated (ก่อน astro:build:done) เพื่อให้ตัวเชื่อม Cloudflare
 * เติม Cache-Control ของไฟล์ /_astro/* ต่อท้ายไฟล์นี้ได้ตามปกติ
 */
export default function securityHeaders(options: { supabaseUrl: string | undefined }): AstroIntegration {
  return {
    name: 'medeow:security-headers',
    hooks: {
      'astro:build:generated': async ({ dir, logger }) => {
        const headersPath = new URL('./_headers', dir);
        let existing = '';
        try {
          existing = await readFile(headersPath, 'utf-8');
        } catch {
          // ยังไม่มีไฟล์ ไม่เป็นไร
        }
        if (existing.trim()) {
          throw new Error(
            'พบไฟล์ public/_headers อยู่แล้ว ให้ย้ายกฎไปไว้ใน src/lib/security-headers.ts แทน เพื่อไม่ให้ header ซ้ำกัน',
          );
        }
        await writeFile(headersPath, renderHeadersFile(options.supabaseUrl));
        logger.info('เขียน security headers ลง _headers แล้ว');
      },
    },
  };
}
