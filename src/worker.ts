/**
 * จุดเริ่มของ Worker (ประกาศใน cloudflare.config.ts)
 *
 * - fetch: ส่งทุกคำขอเว็บให้ Astro เหมือนเดิม (handle ของ @astrojs/cloudflare)
 * - scheduled: Cron Trigger ของ Cloudflare ทุกชั่วโมง (ตั้งใน cloudflare.config.ts)
 *   เปลี่ยนออร์เดอร์ "รอโอน" ที่เกิน settings.order_expiry_hours เป็น cancelled
 *   ยอดเงินที่มีเศษสตางค์ของออร์เดอร์ที่ยกเลิกจะว่าง ให้ออร์เดอร์ใหม่ใช้ได้
 *
 * ถ้า cron ไม่ทำงาน (เช่น ยังไม่ได้ deploy) หน้าเว็บก็ถือว่าออร์เดอร์หมดอายุแล้วอยู่ดี
 * (ดู openCustomerOrder/lookupOrderStatus) แต่ยอดเงินนั้นจะยังถูกจองไว้จนกว่า cron จะเปลี่ยนสถานะ
 */
import { handle } from '@astrojs/cloudflare/handler';
import { createSupabaseOrderRepository } from './lib/orders/repository.server';
import { cancelExpiredOrders } from './lib/orders/service';

async function runCancelExpired(): Promise<void> {
  try {
    const cancelled = await cancelExpiredOrders(createSupabaseOrderRepository());
    console.log(`[cron] cancelled ${cancelled} expired order(s)`);
  } catch (error) {
    // โยนต่อเพื่อให้ Cloudflare บันทึกว่ารอบนี้ล้มเหลว (ดูได้ใน Workers > Logs / Cron Events)
    console.error('[cron] cancel expired orders failed:', error instanceof Error ? error.message : error);
    throw error;
  }
}

export default {
  fetch: handle,
  async scheduled(_controller: ScheduledController, _env: unknown, ctx: ExecutionContext) {
    ctx.waitUntil(runCancelExpired());
  },
} satisfies ExportedHandler<Env>;
