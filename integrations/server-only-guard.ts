import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { AstroIntegration } from 'astro';
import type { Plugin } from 'vite';

/**
 * กันคีย์ลับหลุดไปถึงเบราว์เซอร์ (กติกาข้อ 1, 2) ตรวจตอน build 3 ชั้น:
 *
 * 1. ตอนเริ่ม: PUBLIC_SUPABASE_ANON_KEY ต้องไม่ใช่ service_role key (ค่า PUBLIC_* ถูกฝังในเว็บ)
 * 2. ระหว่าง build: ถ้าโค้ดฝั่งเบราว์เซอร์ import ไฟล์ *.server.ts หรือ cloudflare:workers → build ล้ม
 * 3. หลัง build: ค้นทุกไฟล์ที่ส่งให้เบราว์เซอร์ (HTML, JS, CSS ฯลฯ) ถ้าเจอคำว่า service_role
 *    หรือค่า SUPABASE_SERVICE_ROLE_KEY จริง → build ล้ม
 *
 * ค่าคีย์จริงอ่านจาก process.env / .env เพื่อใช้ค้นหาเท่านั้น ไม่เขียนลงไฟล์และไม่พิมพ์ออก log
 */

// ชื่อไฟล์ *.server.ts (import บางทีไม่ใส่นามสกุล จึงให้นามสกุลเป็นตัวเลือก)
const SERVER_ONLY_FILE = /\.server(\.[cm]?[jt]sx?)?$/;
const SERVER_ONLY_MODULES = new Set(['cloudflare:workers']);
const FORBIDDEN_WORD = 'service_role';
const EXTRA_TEXT_FILES = new Set(['_headers', '_redirects', '_routes.json']);
const TEXT_EXTENSIONS = new Set([
  '.html', '.js', '.mjs', '.cjs', '.css', '.json', '.txt', '.xml', '.svg', '.map', '.webmanifest',
]);

interface Options {
  anonKey: string | undefined;
  serviceRoleKey: string | undefined;
}

function keyRole(key: string): string | null {
  if (key.startsWith('sb_secret_')) return 'service_role';
  if (key.startsWith('sb_publishable_')) return 'anon';
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

/** ชั้นที่ 2: ปลั๊กอิน Vite ตรวจว่าใครเป็นคน import ไฟล์ฝั่งเซิร์ฟเวอร์ */
function serverOnlyImportPlugin(): Plugin {
  const fail = (ctx: { error: (message: string) => never }, what: string, from: string | undefined) =>
    ctx.error(
      `ห้าม import "${what}" ในโค้ดฝั่งเบราว์เซอร์` +
        (from ? ` (พบใน ${path.relative(process.cwd(), from.split('?')[0])})` : '') +
        ' ไฟล์ *.server.ts และ cloudflare:workers ใช้ได้เฉพาะโค้ดฝั่งเซิร์ฟเวอร์ (ดู CLAUDE.md ข้อ 2)',
    );

  return {
    name: 'medeow:server-only-imports',
    enforce: 'pre',
    // ตรวจเฉพาะ environment ที่ทำ bundle ให้เบราว์เซอร์
    applyToEnvironment: (environment) => environment.config.consumer === 'client',
    resolveId(source, importer) {
      const bare = source.split('?')[0];
      if (SERVER_ONLY_MODULES.has(bare) || SERVER_ONLY_FILE.test(bare)) fail(this, source, importer);
      return null;
    },
    // ชั้นสำรอง: ถ้าไฟล์ถูกโหลดมาด้วยชื่ออื่น (เช่น alias) ก็ยังจับได้จาก path จริง
    load(id) {
      const bare = id.split('?')[0];
      if (SERVER_ONLY_FILE.test(bare)) fail(this, path.relative(process.cwd(), bare), undefined);
      return null;
    },
  };
}

async function listFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else files.push(full);
  }
  return files;
}

export default function serverOnlyGuard(options: Options): AstroIntegration {
  return {
    name: 'medeow:server-only-guard',
    hooks: {
      'astro:config:setup': ({ updateConfig }) => {
        // ชั้นที่ 1
        const anonKey = options.anonKey?.trim();
        if (anonKey && keyRole(anonKey) === 'service_role') {
          throw new Error(
            'PUBLIC_SUPABASE_ANON_KEY เป็น service_role key (คีย์ลับ) ห้ามใส่ในตัวแปร PUBLIC_* ' +
              'ให้ใช้ anon / publishable key แทน และเปลี่ยน (rotate) service_role key ใน Supabase ทันที',
          );
        }
        updateConfig({ vite: { plugins: [serverOnlyImportPlugin()] } });
      },

      // ชั้นที่ 3: dir = โฟลเดอร์ไฟล์ที่ส่งให้เบราว์เซอร์ (ไฟล์นิ่ง + /_astro/*)
      'astro:build:done': async ({ dir, logger }) => {
        const clientDir = fileURLToPath(dir);
        const serviceKey = options.serviceRoleKey?.trim();
        const needles = [FORBIDDEN_WORD, ...(serviceKey ? [serviceKey] : [])];

        const files = (await listFiles(clientDir)).filter(
          (file) =>
            TEXT_EXTENSIONS.has(path.extname(file).toLowerCase()) ||
            EXTRA_TEXT_FILES.has(path.basename(file)),
        );

        const leaks: string[] = [];
        for (const file of files) {
          const content = await readFile(file, 'utf-8');
          needles.forEach((needle, index) => {
            if (content.includes(needle)) {
              const what = index === 0 ? `คำว่า "${FORBIDDEN_WORD}"` : 'ค่า SUPABASE_SERVICE_ROLE_KEY';
              leaks.push(`${path.relative(process.cwd(), file)}: ${what}`);
            }
          });
        }

        if (leaks.length > 0) {
          throw new Error(
            `พบข้อมูลลับในไฟล์ที่ส่งให้เบราว์เซอร์ (build ถูกหยุด):\n  - ${leaks.join('\n  - ')}`,
          );
        }
        logger.info(
          `ตรวจ ${files.length} ไฟล์ฝั่งเบราว์เซอร์แล้ว ไม่พบ "${FORBIDDEN_WORD}"` +
            (serviceKey ? ' และไม่พบค่า service_role key' : ' (ไม่ได้ตั้ง SUPABASE_SERVICE_ROLE_KEY ในเครื่อง จึงค้นได้แค่คำ)'),
        );
      },
    },
  };
}
