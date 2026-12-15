import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// เทสต์กับ Supabase จริง (npm run test:admin-orders) แยกจาก npm test เพราะสร้าง/ลบข้อมูลทดสอบในฐานข้อมูลจริง
export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(new URL('./tests/mocks/cloudflare-workers.ts', import.meta.url)),
    },
  },
  test: {
    include: ['scripts/**/*.live.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
  },
});
