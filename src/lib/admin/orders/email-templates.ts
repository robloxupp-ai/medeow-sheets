/**
 * แม่แบบอีเมลที่เจ้าของร้านคัดลอกไปส่งเอง (เว็บไม่ได้ส่งอีเมลเอง)
 *
 * - ข้อความเป็นข้อความล้วน (plain text) ใส่ลงหน้าเว็บด้วย textarea/textContent เท่านั้น ไม่ใช่ HTML (กติกาข้อ 7)
 * - แม่แบบส่งไฟล์มีลิงก์ทำสำเนา: ใช้ได้เฉพาะหน้ารายละเอียดออร์เดอร์ตอนสถานะ "ยืนยันแล้ว รอส่งไฟล์" เท่านั้น
 *   ห้ามส่งข้อความนี้ไป log, audit_log หรือหน้าอื่น
 */

/**
 * TODO เจ้าของร้านยืนยัน: คำลงท้าย ถ้าเจ้าของร้านใช้ "ค่ะ" ให้เปลี่ยนเป็น 'ค่ะ'
 * (ใช้ในทุกแม่แบบอีเมลในไฟล์นี้)
 */
export const POLITE_ENDING = 'ครับ';

export const SHOP_SIGNATURE = 'Medeow Sheets';

export interface EmailDraft {
  to: string;
  subject: string;
  body: string;
}

export interface DeliveryLink {
  /** ชื่อสินค้า (ชุดรวมมีหลายรายการ) */
  name: string;
  url: string;
}

interface OrderInfo {
  customerName: string;
  customerEmail: string;
  productName: string;
  code: string;
}

export function deliveryEmail(
  order: OrderInfo,
  links: readonly DeliveryLink[],
  howToGetUrl: string,
): EmailDraft {
  const p = POLITE_ENDING;
  const linkLines =
    links.length === 1
      ? [links[0].url]
      : links.flatMap((link, i) => [`${i + 1}. ${link.name}`, `   ${link.url}`]);

  const body = [
    `สวัสดี${p}คุณ${order.customerName}`,
    '',
    `ขอบคุณที่สั่งซื้อ ${order.productName} นะ${p} ร้านได้รับเงินเรียบร้อยแล้ว (ออร์เดอร์ ${order.code})`,
    '',
    links.length === 1 ? 'ลิงก์ทำสำเนาเทมเพลต:' : 'ลิงก์ทำสำเนาเทมเพลตทั้งชุด:',
    ...linkLines,
    '',
    `กดลิงก์แล้วกด "ทำสำเนา" ไฟล์จะไปอยู่ใน Google Drive ของคุณเอง แก้ไขได้เต็มที่เลย${p}`,
    `ดูวิธีทำสำเนาทีละขั้นได้ที่: ${howToGetUrl}`,
    '',
    `ติดตรงไหน ตอบกลับอีเมลนี้ได้เลยนะ${p}`,
    `ขอบคุณ${p}`,
    SHOP_SIGNATURE,
  ].join('\n');

  return {
    to: order.customerEmail,
    subject: `ส่งเทมเพลต ${order.productName} (ออร์เดอร์ ${order.code}) | ${SHOP_SIGNATURE}`,
    body,
  };
}

/** ยอดเงินไม่ตรง: เจ้าของร้านต้องแก้ [ใส่ยอดที่ได้รับจริง] ก่อนส่ง */
export function amountMismatchEmail(order: OrderInfo, amountText: string): EmailDraft {
  const p = POLITE_ENDING;
  const body = [
    `สวัสดี${p}คุณ${order.customerName}`,
    '',
    `ร้านตรวจออร์เดอร์ ${order.code} (${order.productName}) แล้ว พบว่ายอดเงินที่ได้รับไม่ตรงกับยอดที่ต้องโอน${p}`,
    `- ยอดที่ต้องโอน: ${amountText}`,
    '- ยอดที่ร้านได้รับ: [ใส่ยอดที่ได้รับจริง]',
    '',
    `รบกวนตอบกลับอีเมลนี้เพื่อตกลงกันว่าจะโอนส่วนที่ขาดเพิ่ม หรือให้ร้านคืนเงิน แล้วร้านจะรีบดำเนินการให้${p}`,
    '',
    `ขอบคุณ${p}`,
    SHOP_SIGNATURE,
  ].join('\n');
  return { to: order.customerEmail, subject: `ออร์เดอร์ ${order.code}: ยอดโอนไม่ตรง | ${SHOP_SIGNATURE}`, body };
}

export function paymentNotFoundEmail(order: OrderInfo, amountText: string): EmailDraft {
  const p = POLITE_ENDING;
  const body = [
    `สวัสดี${p}คุณ${order.customerName}`,
    '',
    `ร้านยังไม่พบเงินเข้าบัญชีตามยอด ${amountText} ของออร์เดอร์ ${order.code} (${order.productName})${p}`,
    '',
    'รบกวนช่วยตรวจในแอปธนาคารว่า',
    '- รายการโอนขึ้นว่า "สำเร็จ"',
    '- โอนเข้าพร้อมเพย์ของร้านตาม QR ในหน้าชำระเงิน',
    `แล้วตอบกลับอีเมลนี้พร้อมสลิปอีกครั้ง ร้านจะตรวจให้ทันที${p}`,
    '',
    `ขอบคุณ${p}`,
    SHOP_SIGNATURE,
  ].join('\n');
  return { to: order.customerEmail, subject: `ออร์เดอร์ ${order.code}: ยังไม่พบเงินเข้า | ${SHOP_SIGNATURE}`, body };
}

/** ลิงก์เปิดหน้าเขียนอีเมลใน Gmail (เติมผู้รับ หัวเรื่อง เนื้อหา) */
export function gmailComposeUrl(draft: EmailDraft): string {
  const params = [
    'view=cm',
    'fs=1',
    `to=${encodeURIComponent(draft.to)}`,
    `su=${encodeURIComponent(draft.subject)}`,
    `body=${encodeURIComponent(draft.body)}`,
  ];
  return `https://mail.google.com/mail/?${params.join('&')}`;
}

/** ลิงก์ mailto: เปิดแอปอีเมลในเครื่อง (สำรอง เผื่อไม่ได้ใช้ Gmail) */
export function mailtoUrl(draft: EmailDraft): string {
  return `mailto:${encodeURIComponent(draft.to)}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
}
