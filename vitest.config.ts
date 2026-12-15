import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// เทสต์รันใน Node ไม่ใช่ใน Worker จึงแทน cloudflare:workers ด้วยตัวปลอม (ค่า env ว่าง)
export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(new URL('./tests/mocks/cloudflare-workers.ts', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
