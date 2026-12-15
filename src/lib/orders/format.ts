/**
 * ข้อความที่ลูกค้าเห็นเกี่ยวกับออร์เดอร์: ยอดเงิน สถานะ วันเวลา (ภาษาไทย ไม่มีข้อมูลภายใน)
 */

export const ORDER_STATUSES = [
  'awaiting_payment',
  'slip_uploaded',
  'verified',
  'delivered',
  'rejected',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** สถานะที่ยังค้างอยู่ (ยอดเงินต้องไม่ซ้ำกันในกลุ่มนี้ ตรงกับ unique index orders_pending_amount_key) */
export const PENDING_STATUSES: readonly OrderStatus[] = ['awaiting_payment', 'slip_uploaded'];

/**
 * ยอดเงินแบบเต็มทุกสตางค์ เช่น 19937 → "฿199.37", 19900 → "฿199.00"
 * ใช้กับยอดที่ต้องโอน (ต้องเห็นเศษสตางค์ชัดเสมอ) ต่างจาก formatBaht ที่ตัด .00 ทิ้ง
 */
export function formatSatangExact(satang: number): string {
  const baht = Math.trunc(satang / 100);
  const rest = Math.abs(satang % 100);
  return `฿${baht.toLocaleString('en-US')}.${String(rest).padStart(2, '0')}`;
}

export interface StatusView {
  /** ข้อความสั้น */
  label: string;
  /** คำอธิบายต่อท้าย */
  detail: string;
  tone: 'info' | 'warning' | 'success' | 'danger';
}

/** สถานะเป็นภาษาไทยสำหรับลูกค้า (ไม่มีลิงก์ทำสำเนาในข้อความนี้เด็ดขาด) */
export function describeStatus(status: OrderStatus, rejectReason?: string | null): StatusView {
  switch (status) {
    case 'awaiting_payment':
      return {
        label: 'รอโอน',
        detail: 'ร้านยังไม่ได้รับสลิป กรุณาโอนตามยอดแล้วแนบสลิปในหน้าชำระเงิน',
        tone: 'warning',
      };
    case 'slip_uploaded':
      return {
        label: 'ได้รับสลิปแล้ว รอตรวจ',
        detail: 'ร้านกำลังตรวจยอดเงินเข้าจริงในบัญชี ตรวจแล้วจะส่งลิงก์ทางอีเมล',
        tone: 'info',
      };
    case 'verified':
      return {
        label: 'ตรวจแล้ว',
        detail: 'ยอดเงินเข้าแล้ว ร้านกำลังส่งลิงก์ทำสำเนาไปที่อีเมลของคุณ',
        tone: 'success',
      };
    case 'delivered':
      return {
        label: 'ส่งลิงก์แล้ว',
        detail: 'ร้านส่งลิงก์ทำสำเนาไปที่อีเมลแล้ว ถ้าไม่เจอ ลองดูในโฟลเดอร์สแปมหรือโปรโมชัน',
        tone: 'success',
      };
    case 'rejected': {
      const reason = (rejectReason ?? '').trim();
      return {
        label: 'มีปัญหา',
        detail: reason ? `เหตุผล: ${reason}` : 'กรุณาติดต่อร้านพร้อมเลขออร์เดอร์',
        tone: 'danger',
      };
    }
    case 'cancelled':
      return {
        label: 'ยกเลิกแล้ว',
        detail: 'ออร์เดอร์หมดเวลาโอน ถ้ายังต้องการสินค้า สั่งซื้อใหม่ได้เลย (ถ้าโอนไปแล้ว ติดต่อร้าน)',
        tone: 'danger',
      };
  }
}

/** วันเวลาแบบไทย เวลาประเทศไทย เช่น "15 ธ.ค. 2569 14:05 น." */
export function formatThaiDateTime(date: Date): string {
  const text = new Intl.DateTimeFormat('th-TH', {
    timeZone: 'Asia/Bangkok',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return `${text} น.`;
}
