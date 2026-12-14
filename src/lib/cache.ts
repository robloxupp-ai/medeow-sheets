/**
 * แคชข้อมูลสั้นๆ ในหน่วยความจำของ Worker + ค่า Cache-Control ของหน้าที่ใช้ข้อมูลสินค้า
 *
 * ทำไมต้องมี 2 ชั้น:
 *   - Cache-Control (s-maxage / stale-while-revalidate) บอกเบราว์เซอร์และแคชระหว่างทางว่าเก็บได้นานแค่ไหน
 *     แต่ Cloudflare "ไม่" เก็บแคชหน้าเว็บที่ Worker สร้างเองอัตโนมัติ
 *   - memoize() จึงเก็บผลจาก Supabase ไว้ในหน่วยความจำของ Worker อีกชั้น ทำให้ไม่ต้องเรียกฐานข้อมูล
 *     ทุกครั้งที่มีคนเข้า (แต่ละเครื่องของ Cloudflare มีแคชของตัวเอง และอาจถูกล้างเมื่อ Worker เริ่มใหม่)
 *
 * ห้ามใช้ memoize กับข้อมูลที่ขึ้นกับผู้ใช้แต่ละคน (เช่น ออร์เดอร์, session แอดมิน)
 */

/** ถ้าโหลดใหม่ไม่สำเร็จ ยอมใช้ข้อมูลเก่าที่อายุไม่เกินนี้แทน (ให้ร้านไม่ล่มเพราะฐานข้อมูลสะดุดชั่วครู่) */
const SERVE_STALE_ON_ERROR_MS = 5 * 60_000;

interface Entry<T> {
  value: T;
  storedAt: number;
}

/**
 * ครอบฟังก์ชันโหลดข้อมูล (ไม่มีพารามิเตอร์) ให้จำผลไว้ ttlMs มิลลิวินาที
 * - เก็บเฉพาะ "ข้อมูลที่โหลดเสร็จแล้ว" ไม่แชร์ promise ที่กำลังโหลดข้ามคำขอ
 *   (Cloudflare Workers ไม่ยอมให้คำขอหนึ่งรอ promise ที่อีกคำขอสร้าง) ตอนแคชหมดอายุ
 *   ถ้ามีหลายคนเข้าพร้อมกัน แต่ละคำขอจะโหลดเอง ซึ่งเกิดแค่ช่วงสั้นๆ นาทีละครั้ง
 * - โหลดใหม่ไม่สำเร็จแต่มีข้อมูลเก่าไม่เกิน 5 นาที → ใช้ของเก่า (บันทึก log) ถ้าไม่มี → โยน error ต่อ
 */
export function memoize<T>(ttlMs: number, loader: () => Promise<T>): () => Promise<T> {
  let entry: Entry<T> | null = null;

  return async () => {
    const now = Date.now();
    if (entry && now - entry.storedAt < ttlMs) return entry.value;

    try {
      const value = await loader();
      entry = { value, storedAt: Date.now() };
      return value;
    } catch (error) {
      if (entry && Date.now() - entry.storedAt < ttlMs + SERVE_STALE_ON_ERROR_MS) {
        console.error('[cache] reload failed, serving stale data:',
          error instanceof Error ? error.message : String(error));
        return entry.value;
      }
      throw error;
    }
  };
}

/** หน้าที่แสดงข้อมูลสินค้า: แคชได้ 60 วินาที แล้วใช้ของเก่าต่อได้อีก 5 นาทีระหว่างโหลดใหม่ */
export const SHOP_PAGE_CACHE_CONTROL = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

/** หน้าที่ห้ามเก็บแคช (หน้า error, ข้อมูลเฉพาะคน) */
export const NO_STORE_CACHE_CONTROL = 'no-store';

/**
 * ใส่ Cache-Control ให้หน้า server render ที่แสดงข้อมูลสินค้า
 * ใช้ในหน้า .astro: setShopPageCache(Astro.response.headers)
 * ห้ามใช้กับหน้าที่มีข้อมูลเฉพาะคน (checkout, order-status, admin)
 */
export function setShopPageCache(headers: Headers): void {
  headers.set('Cache-Control', SHOP_PAGE_CACHE_CONTROL);
}
