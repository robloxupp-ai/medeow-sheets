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
  { label: 'วิธีรับไฟล์', href: '/how-to-get' },
  { label: 'เช็กสถานะออร์เดอร์', href: '/order-status' },
];

/** หน้านโยบาย (สร้างในงานที่ 16) ใช้ทั้งท้ายเว็บและช่องยินยอมในหน้าสั่งซื้อ */
export const policyHref = {
  privacy: '/policy/privacy',
  terms: '/policy/terms',
  refund: '/policy/refund',
} as const;

/** ลิงก์นโยบายท้ายเว็บ */
export const policyLinks: NavLink[] = [
  { label: 'นโยบายความเป็นส่วนตัว', href: policyHref.privacy },
  { label: 'เงื่อนไขการใช้งาน', href: policyHref.terms },
  { label: 'นโยบายการคืนเงิน', href: policyHref.refund },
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

/**
 * ลิงก์ไปหน้าสินค้า /products/<slug> (ชุดรวมก็ใช้หน้าเดียวกัน)
 * เมนู "ชุดรวม" (/bundle) พาไปหน้าชุดรวมชุดแรกให้เอง ดู src/pages/bundle.astro
 */
export function productHref(product: { slug: string }): string {
  return `/products/${product.slug}`;
}

/** ลิงก์ไปหน้าสั่งซื้อของสินค้า */
export function checkoutHref(product: { slug: string }): string {
  return `/checkout/${product.slug}`;
}

/**
 * แพ็กเกจรับแก้งาน (หน้า /services)
 * ราคานี้เป็น "ราคาเริ่มต้น" ที่โชว์บนหน้าเว็บเท่านั้น ไม่ได้ใช้คิดเงิน ราคาจริงของแต่ละงานอยู่ในใบเสนอราคาที่ร้านส่งให้
 * TODO เจ้าของร้าน: ยืนยันราคาเริ่มต้น (500 / 1,500 บาท) และรายการที่รวมในแต่ละแพ็กเกจ แก้ที่นี่ที่เดียว
 */
export interface ServicePackage {
  title: string;
  startingPriceBaht: number;
  description: string;
  includes: string[];
}

export const servicePackages: ServicePackage[] = [
  {
    title: 'ปรับเทมเพลตให้เข้ากับงาน',
    startingPriceBaht: 500,
    description: 'มีไฟล์ Google Sheets อยู่แล้ว แต่ยังไม่ตรงกับงาน ให้ร้านช่วยปรับให้พอดี',
    includes: [
      'เพิ่ม ลด หรือแก้คอลัมน์และหัวตารางให้ตรงกับงานจริง',
      'แก้หรือเพิ่มสูตรคำนวณ',
      'จัดหน้าตาให้อ่านง่าย พร้อมแท็บวิธีใช้',
    ],
  },
  {
    title: 'ทำระบบอัตโนมัติเล็ก',
    startingPriceBaht: 1500,
    description: 'งานที่ต้องทำมือซ้ำทุกสัปดาห์ ให้สคริปต์ทำแทน กดปุ่มเดียวหรือให้ทำงานเองตามเวลา',
    includes: [
      'เขียน Google Apps Script ทำงานซ้ำแทนคุณ',
      'ตั้งเวลาให้ทำงานเอง เช่น ทุกเช้าวันจันทร์',
      'คู่มือสั้นๆ วิธีใช้และวิธีปิดระบบ',
    ],
  },
];

/** หน้ารวมสินค้า กรองตามประเภท: ทั้งหมด / ชิ้นเดียว / ชุดรวม */
export const productFilters = [
  { key: 'all', label: 'ทั้งหมด', href: '/products' },
  { key: 'single', label: 'ชิ้นเดียว', href: '/products?type=single' },
  { key: 'bundle', label: 'ชุดรวม', href: '/products?type=bundle' },
] as const;

export type ProductFilterKey = (typeof productFilters)[number]['key'];
