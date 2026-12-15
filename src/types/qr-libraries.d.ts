// ชนิดข้อมูลของไลบรารี QR ที่ไม่มี type มาให้ (ใช้แค่ฟังก์ชันที่เรียกจริงใน src/lib/orders/promptpay.server.ts)

declare module 'promptpay-qr' {
  /** สร้างข้อความ EMVCo ของ QR พร้อมเพย์ (amount เป็นบาท เช่น 199.37) */
  function generatePayload(target: string, options: { amount?: number }): string;
  export default generatePayload;
}

// ใช้ส่วนย่อยของ qrcode โดยตรง: ตัวหลักฝั่งเซิร์ฟเวอร์ดึงตัววาด PNG ที่ต้องใช้ zlib ของ Node มาด้วย
declare module 'qrcode/lib/core/qrcode' {
  export interface QRCodeData {
    modules: { size: number; data: Uint8Array; get(row: number, col: number): number };
  }
  export function create(
    text: string,
    options?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' },
  ): QRCodeData;
}

declare module 'qrcode/lib/renderer/svg-tag' {
  import type { QRCodeData } from 'qrcode/lib/core/qrcode';
  export function render(
    qrData: QRCodeData,
    options?: { margin?: number; width?: number; color?: { dark?: string; light?: string } },
  ): string;
}
