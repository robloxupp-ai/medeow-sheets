/**
 * ข้อมูลร้านที่ใช้ร่วมกันหลายหน้า (เมนู ลิงก์ท้ายเว็บ)
 * ห้ามใส่ข้อมูลลับหรือข้อมูลส่วนตัวในไฟล์นี้ อีเมลติดต่ออ่านจาก PUBLIC_CONTACT_EMAIL
 *
 * TODO: หน้าส่วนใหญ่ในลิงก์ด้านล่างยังไม่ได้สร้าง (ทำในงานถัดๆ ไป) ถ้าเปลี่ยนที่อยู่หน้า แก้ที่นี่ที่เดียว
 */

export interface NavLink {
  label: string;
  href: string;
}

export const SITE_NAME = 'Medeow Sheets';

/** เมนูหลักบนแถบด้านบน */
export const mainNav: NavLink[] = [
  { label: 'สินค้า', href: '/products' },
  { label: 'ชุดรวม', href: '/bundle' },
  { label: 'รับแก้งาน', href: '/services' },
  { label: 'ของฟรี', href: '/free' },
];

/** ปุ่มเด่นบนแถบด้านบน */
export const primaryCta: NavLink = { label: 'ดูเทมเพลต', href: '/products' };

/** ลิงก์ช่วยเหลือท้ายเว็บ */
export const helpLinks: NavLink[] = [
  { label: 'วิธีรับไฟล์', href: '/how-to-get-files' },
  { label: 'เช็กสถานะออร์เดอร์', href: '/order-status' },
];

/** ลิงก์นโยบายท้ายเว็บ */
export const policyLinks: NavLink[] = [
  { label: 'นโยบายความเป็นส่วนตัว', href: '/privacy' },
  { label: 'เงื่อนไขการใช้งาน', href: '/terms' },
  { label: 'นโยบายการคืนเงิน', href: '/refund-policy' },
];

/** ช่อง YouTube ของร้าน (ข้อมูลสาธารณะ) */
export const youtube = {
  handle: '@medeow',
  href: 'https://www.youtube.com/@medeow',
} as const;

/** อีเมลติดต่อร้าน อ่านจาก env ตอน build คืน null ถ้ายังไม่ได้ตั้ง หรือรูปแบบไม่ใช่อีเมล */
export function getContactEmail(): string | null {
  const value = (import.meta.env.PUBLIC_CONTACT_EMAIL ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

/**
 * คลิปที่โชว์บนหน้าแรก (ส่วน "คลิปจากช่อง @medeow")
 * youtubeId = รหัส 11 ตัวท้ายลิงก์ YouTube เช่น https://www.youtube.com/watch?v=XXXXXXXXXXX → 'XXXXXXXXXXX'
 * TODO เจ้าของร้าน: ใส่ youtubeId และชื่อคลิปจริง (ตอนนี้เป็น null หน้าแรกจะแสดงกล่อง TODO แทนคลิป)
 */
export const homeVideo: { youtubeId: string | null; title: string } = {
  youtubeId: null,
  title: 'TODO: ชื่อคลิปจากช่อง @medeow',
};

/** ลิงก์ไปหน้าสินค้า: ชุดรวมไปหน้า /bundle สินค้าเดี่ยวไปหน้า /products/<slug> */
export function productHref(product: { slug: string; type: 'single' | 'bundle' }): string {
  return product.type === 'bundle' ? '/bundle' : `/products/${product.slug}`;
}
