/**
 * คำนวณความต่างของสี (contrast ratio) ตามสูตร WCAG 2.x
 * ใช้ในหน้า /styleguide เพื่อตรวจว่าคู่สีตัวอักษร/พื้นหลังผ่านเกณฑ์ AA
 * AA: ตัวอักษรปกติ >= 4.5, ตัวอักษรใหญ่ (24px ขึ้นไป หรือ 18.66px ตัวหนา) และไอคอน/ขอบ >= 3
 */

/** แปลง #rgb หรือ #rrggbb เป็น [r, g, b] ช่วง 0-255 */
export function hexToRgb(hex: string): [number, number, number] {
  let value = hex.trim().replace(/^#/, '');
  if (value.length === 3) value = [...value].map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error(`สีไม่ถูกรูปแบบ: ${hex}`);
  const n = Number.parseInt(value, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

/** ผสมสีโปร่งใสลงบนพื้น เช่น danger 10% บนพื้น bg (ใช้คำนวณพื้นของกล่องแจ้งเตือน) */
export function mix(top: string, bottom: string, alpha: number): string {
  const t = hexToRgb(top);
  const b = hexToRgb(bottom);
  const out = t.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export type WcagLevel = 'AAA' | 'AA' | 'AA ตัวใหญ่' | 'ไม่ผ่าน';

export function wcagLevel(ratio: number): WcagLevel {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  if (ratio >= 3) return 'AA ตัวใหญ่';
  return 'ไม่ผ่าน';
}
