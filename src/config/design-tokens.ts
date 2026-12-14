/**
 * ค่าสีของระบบดีไซน์ (ต้องตรงกับ @theme ใน src/styles/global.css)
 * ไฟล์นี้ใช้แสดงและตรวจความต่างของสีในหน้า /styleguide เท่านั้น ถ้าแก้สีต้องแก้ทั้งสองที่
 */
export const colors = {
  bg: '#0b0b0c',
  surface: '#151517',
  'surface-2': '#1e1e21',
  border: '#2a2a2e',
  text: '#f5f5f4',
  muted: '#a1a1aa',
  accent: '#ff6a1a',
  'accent-hover': '#ff8a3d',
  success: '#22c55e',
  danger: '#ef4444',
  'on-accent': '#0b0b0c',
} as const;

export type ColorToken = keyof typeof colors;
