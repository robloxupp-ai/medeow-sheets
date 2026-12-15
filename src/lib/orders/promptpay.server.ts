/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (อ่านเลขพร้อมเพย์จาก cloudflare:workers)
 * ============================================================================
 *
 * QR พร้อมเพย์แบบมียอดในตัว สร้างฝั่งเซิร์ฟเวอร์ทุกครั้ง
 * - เลขพร้อมเพย์ (PROMPTPAY_ID) เป็น Secret ของ Worker ห้ามใส่ในโค้ด (กติกาข้อ 1)
 * - ข้อความในรูป QR สร้างด้วย promptpay-qr (มาตรฐาน EMVCo ของ ธปท.) แล้ววาดเป็น SVG ด้วย qrcode
 * - ยอดเงินมาจากฐานข้อมูล (amount_satang) เท่านั้น
 */
import { env } from 'cloudflare:workers';
import generatePayload from 'promptpay-qr';
import { create } from 'qrcode/lib/core/qrcode';
import { render } from 'qrcode/lib/renderer/svg-tag';

/** เบอร์มือถือ 10 หลัก (0xxxxxxxxx), เลขผู้เสียภาษี/บัตรประชาชน 13 หลัก หรือ e-Wallet 15 หลัก */
const PROMPTPAY_ID_PATTERN = /^(0\d{9}|\d{13}|\d{15})$/;

/** อ่านเลขพร้อมเพย์ (ตัดขีด/ช่องว่างออก) คืน null ถ้ายังไม่ได้ตั้ง หรือรูปแบบผิด */
export function getPromptPayId(): string | null {
  const values = env as unknown as Record<string, unknown>;
  const raw = typeof values.PROMPTPAY_ID === 'string' ? values.PROMPTPAY_ID : '';
  const digits = raw.replace(/[\s-]/g, '');
  if (!digits) return null;
  if (!PROMPTPAY_ID_PATTERN.test(digits)) {
    console.error('[promptpay] PROMPTPAY_ID has an invalid format');
    return null;
  }
  return digits;
}

/** ข้อความ EMVCo ของ QR พร้อมเพย์ที่มียอดเงิน (สตางค์ → บาท 2 ตำแหน่ง) */
export function buildPromptPayPayload(promptPayId: string, amountSatang: number): string {
  if (!Number.isInteger(amountSatang) || amountSatang <= 0) throw new Error('promptpay: invalid amount');
  return generatePayload(promptPayId, { amount: amountSatang / 100 });
}

/** รูป QR เป็น SVG (พื้นขาว ขอบเงียบ 4 ช่องตามมาตรฐาน แอปธนาคารสแกนง่าย) */
export function renderQrSvg(payload: string): string {
  const qr = create(payload, { errorCorrectionLevel: 'M' });
  return render(qr, { margin: 4, color: { dark: '#000000', light: '#ffffff' } });
}

/** SVG → data URL ใช้ใน <img src> ได้เลย (ไม่ต้องใส่ HTML ดิบลงหน้าเว็บ) */
export function svgToDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/** รวมทุกขั้น: คืน data URL ของรูป QR หรือ null ถ้ายังไม่ได้ตั้งเลขพร้อมเพย์ */
export function promptPayQrDataUrl(amountSatang: number): string | null {
  const id = getPromptPayId();
  if (!id) return null;
  return svgToDataUrl(renderQrSvg(buildPromptPayPayload(id, amountSatang)));
}
