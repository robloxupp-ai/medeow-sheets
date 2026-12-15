/**
 * เมนูหลังบ้าน (ใช้ใน src/layouts/AdminLayout.astro)
 * ready = false → src/pages/admin/[section].astro แสดงว่า "เร็วๆ นี้"
 * งานถัดไปสร้างไฟล์หน้าจริง (เช่น src/pages/admin/orders.astro) แล้วเปลี่ยน ready เป็น true
 */
export interface AdminMenuItem {
  href: string;
  label: string;
  /** ชื่อ path หลัง /admin/ (ว่าง = /admin) */
  section: string;
  ready: boolean;
}

export const ADMIN_MENU: readonly AdminMenuItem[] = [
  { href: '/admin', label: 'ภาพรวม', section: '', ready: false },
  { href: '/admin/orders', label: 'ออร์เดอร์', section: 'orders', ready: false },
  { href: '/admin/products', label: 'สินค้า', section: 'products', ready: false },
  { href: '/admin/quotes', label: 'ใบเสนอราคา', section: 'quotes', ready: false },
  { href: '/admin/free-signups', label: 'รายชื่อของฟรี', section: 'free-signups', ready: false },
  { href: '/admin/settings', label: 'ตั้งค่า', section: 'settings', ready: false },
  { href: '/admin/history', label: 'ประวัติ', section: 'history', ready: false },
];

export function findMenuItem(section: string): AdminMenuItem | undefined {
  return ADMIN_MENU.find((item) => item.section === section);
}
