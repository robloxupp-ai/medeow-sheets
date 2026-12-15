/**
 * งานจัดการออร์เดอร์ในหลังบ้าน: กติกาการเปลี่ยนสถานะ (โค้ดล้วน ไม่ผูกกับ Supabase ทดสอบได้ใน tests/admin/)
 *
 * ลำดับสถานะที่แอดมินเปลี่ยนได้ (นอกจากนี้ห้ามทั้งหมด):
 *   slip_uploaded → verified   (verify: ต้องมีเลขอ้างอิงจากแอปธนาคาร ห้ามซ้ำกับออร์เดอร์อื่น)
 *   slip_uploaded → rejected   (reject: ต้องมีเหตุผล ลูกค้าเห็นเหตุผลนี้ในหน้าเช็กสถานะ)
 *   verified      → delivered  (deliver: หลังส่งอีเมลลิงก์ทำสำเนาแล้ว)
 *
 * ทุกการเปลี่ยนสถานะ:
 *   - อัปเดตแบบมีเงื่อนไข (WHERE status = สถานะเดิม) กันกดซ้ำ/กดพร้อมกันสองเครื่อง
 *     ถ้าสถานะเปลี่ยนไปก่อนแล้ว จะไม่มีแถวถูกแก้ และตอบว่า "สถานะเปลี่ยนไปแล้ว"
 *   - บันทึก audit_log ทุกครั้ง (ห้ามใส่ลิงก์ทำสำเนาใน log)
 */
import type { OrderStatus } from '../../orders/format';

export type AdminOrderAction = 'verify' | 'reject' | 'deliver';

export const ORDER_TRANSITIONS: Readonly<Record<AdminOrderAction, { from: OrderStatus; to: OrderStatus }>> = {
  verify: { from: 'slip_uploaded', to: 'verified' },
  reject: { from: 'slip_uploaded', to: 'rejected' },
  deliver: { from: 'verified', to: 'delivered' },
};

/** สิ่งที่เขียนลงแถวออร์เดอร์พร้อมการเปลี่ยนสถานะ */
export type StatusPatch =
  | { status: 'verified'; bankRef: string; verifiedAt: string }
  | { status: 'rejected'; rejectReason: string }
  | { status: 'delivered'; deliveredAt: string };

export type UpdateOutcome =
  /** แก้สำเร็จ 1 แถว */
  | 'updated'
  /** ไม่มีแถวที่สถานะยังเป็นสถานะเดิม (มีคนเปลี่ยนไปก่อน หรือไม่พบออร์เดอร์) */
  | 'stale'
  /** เลขอ้างอิงธนาคารชนกับออร์เดอร์อื่น (unique index orders_bank_ref_key) */
  | 'duplicate_bank_ref';

/**
 * สิ่งที่ต้องทำกับฐานข้อมูล (ของจริงใช้ session ของแอดมิน + RLS อยู่ใน repository.server.ts ของปลอมอยู่ในเทสต์)
 * ทุกฟังก์ชันโยน error ได้เมื่อระบบล่ม ผู้เรียกต้องตอบข้อความกลางๆ (กติกาข้อ 10)
 */
export interface AdminOrderRepository {
  /** สถานะปัจจุบัน (null = ไม่พบออร์เดอร์) */
  getStatus(code: string): Promise<OrderStatus | null>;
  /** รหัสออร์เดอร์อื่นที่ใช้เลขอ้างอิงนี้แล้ว (null = ยังไม่มี) */
  findCodeByBankRef(bankRef: string, exceptCode: string): Promise<string | null>;
  /** UPDATE ... WHERE code = code AND status = from */
  updateStatus(code: string, from: OrderStatus, patch: StatusPatch): Promise<UpdateOutcome>;
  /** บันทึกโน้ตแอดมิน (false = ไม่พบออร์เดอร์) */
  saveNote(code: string, note: string | null): Promise<boolean>;
  /** เพิ่มแถวใน audit_log (target = orders/code) */
  audit(action: string, code: string, detail: Record<string, string | number | boolean>): Promise<void>;
}

export type TransitionInput =
  | { action: 'verify'; bankRef: string }
  | { action: 'reject'; reason: string }
  | { action: 'deliver' };

export type TransitionResult =
  | { ok: true; status: OrderStatus; auditFailed: boolean }
  | { ok: false; kind: 'not_found' }
  /** สถานะตอนนี้ไม่ใช่สถานะที่ปุ่มนี้ใช้ได้ (ผิดลำดับ หรือมีคนเปลี่ยนไปก่อน) */
  | { ok: false; kind: 'wrong_status'; current: OrderStatus }
  | { ok: false; kind: 'duplicate_bank_ref'; otherCode: string | null };

export async function transitionOrder(
  repo: AdminOrderRepository,
  code: string,
  input: TransitionInput,
  now: () => Date = () => new Date(),
): Promise<TransitionResult> {
  const { from, to } = ORDER_TRANSITIONS[input.action];

  const current = await repo.getStatus(code);
  if (current === null) return { ok: false, kind: 'not_found' };
  if (current !== from) return { ok: false, kind: 'wrong_status', current };

  let patch: StatusPatch;
  const detail: Record<string, string> = { from, to };
  switch (input.action) {
    case 'verify': {
      const other = await repo.findCodeByBankRef(input.bankRef, code);
      if (other) return { ok: false, kind: 'duplicate_bank_ref', otherCode: other };
      patch = { status: 'verified', bankRef: input.bankRef, verifiedAt: now().toISOString() };
      detail.bank_ref = input.bankRef;
      break;
    }
    case 'reject':
      patch = { status: 'rejected', rejectReason: input.reason };
      detail.reason = input.reason.slice(0, 200);
      break;
    case 'deliver':
      // ห้ามใส่ลิงก์ทำสำเนาลง log (กติกาของงานนี้ข้อ 5) บันทึกแค่ว่าส่งแล้ว
      patch = { status: 'delivered', deliveredAt: now().toISOString() };
      break;
  }

  const outcome = await repo.updateStatus(code, from, patch);
  if (outcome === 'duplicate_bank_ref') {
    // อีกเครื่องยืนยันออร์เดอร์อื่นด้วยเลขเดียวกันในจังหวะเดียวกัน
    const other = input.action === 'verify' ? await repo.findCodeByBankRef(input.bankRef, code) : null;
    return { ok: false, kind: 'duplicate_bank_ref', otherCode: other };
  }
  if (outcome === 'stale') {
    const latest = await repo.getStatus(code);
    if (latest === null) return { ok: false, kind: 'not_found' };
    return { ok: false, kind: 'wrong_status', current: latest };
  }

  const auditFailed = !(await tryAudit(repo, `admin.order.${input.action}`, code, detail));
  return { ok: true, status: to, auditFailed };
}

export async function saveAdminNote(
  repo: AdminOrderRepository,
  code: string,
  note: string,
): Promise<{ ok: true; auditFailed: boolean } | { ok: false; kind: 'not_found' }> {
  const saved = await repo.saveNote(code, note === '' ? null : note);
  if (!saved) return { ok: false, kind: 'not_found' };
  // เก็บแค่ความยาว ไม่เก็บเนื้อหาโน้ตใน log (อาจมีข้อมูลส่วนตัวของลูกค้า)
  const auditFailed = !(await tryAudit(repo, 'admin.order.note', code, { length: note.length }));
  return { ok: true, auditFailed };
}

/** บันทึก audit_log ลองใหม่ 1 ครั้งถ้าล้มเหลว (สถานะเปลี่ยนไปแล้ว จึงไม่ย้อนกลับ แต่แจ้งแอดมิน) */
async function tryAudit(
  repo: AdminOrderRepository,
  action: string,
  code: string,
  detail: Record<string, string | number | boolean>,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await repo.audit(action, code, detail);
      return true;
    } catch (error) {
      console.error(`[admin/orders] audit ${action} failed:`, error instanceof Error ? error.message : error);
    }
  }
  return false;
}

/* ---------------------------------------------------------------------------
 * ข้อความ/ป้ายสถานะในหลังบ้าน
 * ------------------------------------------------------------------------- */

export type StatusTone = 'neutral' | 'accent' | 'ready' | 'success' | 'danger' | 'muted';

export const ADMIN_STATUS_VIEW: Readonly<Record<OrderStatus, { label: string; tone: StatusTone }>> = {
  awaiting_payment: { label: 'รอโอน', tone: 'neutral' },
  slip_uploaded: { label: 'รอตรวจสลิป', tone: 'accent' },
  verified: { label: 'ยืนยันแล้ว รอส่งไฟล์', tone: 'ready' },
  delivered: { label: 'ส่งไฟล์แล้ว', tone: 'success' },
  rejected: { label: 'ปฏิเสธ', tone: 'danger' },
  cancelled: { label: 'ยกเลิก (หมดเวลา)', tone: 'muted' },
};

/** ข้อความตอบแอดมินเมื่อทำไม่สำเร็จ (ไม่มีรายละเอียดภายใน) */
export function transitionErrorMessage(result: Exclude<TransitionResult, { ok: true }>): string {
  switch (result.kind) {
    case 'not_found':
      return 'ไม่พบออร์เดอร์นี้';
    case 'wrong_status':
      return `ทำรายการนี้ไม่ได้ เพราะสถานะตอนนี้คือ "${ADMIN_STATUS_VIEW[result.current].label}" (อาจมีคนกดไปแล้วจากอีกเครื่อง) กรุณารีเฟรชหน้า`;
    case 'duplicate_bank_ref':
      return result.otherCode
        ? `เลขอ้างอิงนี้ถูกใช้ยืนยันออร์เดอร์ ${result.otherCode} ไปแล้ว ห้ามใช้สลิป/รายการเงินเข้าเดียวกันกับ 2 ออร์เดอร์ กรุณาตรวจในแอปธนาคารอีกครั้ง`
        : 'เลขอ้างอิงนี้ถูกใช้กับออร์เดอร์อื่นไปแล้ว กรุณาตรวจในแอปธนาคารอีกครั้ง';
  }
}

/* ---------------------------------------------------------------------------
 * แบ่งหน้ารายการออร์เดอร์
 * ค่าเริ่มต้น (ไม่กรองสถานะ): "รอตรวจสลิป" ขึ้นก่อน (เก่าสุดก่อน = รอนานสุดก่อน) แล้วตามด้วยที่เหลือ (ใหม่สุดก่อน)
 * PostgREST เรียงตามเงื่อนไขไม่ได้ จึงดึง 2 กลุ่มแยกกันแล้วต่อกัน ฟังก์ชันนี้บอกว่าแต่ละกลุ่มต้องดึงช่วงไหน
 * ------------------------------------------------------------------------- */

export const ORDERS_PAGE_SIZE = 25;

export interface RowRange {
  /** index เริ่ม (นับจาก 0) */
  from: number;
  /** index สุดท้าย (รวมตัวนี้) */
  to: number;
}

export function planOrdersPage(
  page: number,
  firstGroupCount: number,
  pageSize: number = ORDERS_PAGE_SIZE,
): { first: RowRange | null; rest: RowRange | null } {
  const start = (Math.max(1, Math.floor(page)) - 1) * pageSize;
  const end = start + pageSize - 1;

  const first = start < firstGroupCount ? { from: start, to: Math.min(end, firstGroupCount - 1) } : null;
  const restStart = Math.max(0, start - firstGroupCount);
  const restEnd = end - firstGroupCount;
  const rest = restEnd >= 0 ? { from: restStart, to: restEnd } : null;
  return { first, rest };
}

export function pageCount(total: number, pageSize: number = ORDERS_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/* ---------------------------------------------------------------------------
 * ไทม์ไลน์สถานะในหน้ารายละเอียด
 * ------------------------------------------------------------------------- */

export interface TimelineSource {
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
  transferAt: string | null;
  slipPath: string | null;
  verifiedAt: string | null;
  deliveredAt: string | null;
  bankRef: string | null;
  rejectReason: string | null;
}

export interface AuditEntry {
  action: string;
  createdAt: string;
}

export interface TimelineEvent {
  at: string;
  label: string;
  detail?: string;
}

/** รวมเวลาจากคอลัมน์ของออร์เดอร์กับ audit_log ของออร์เดอร์นี้ เรียงเก่า → ใหม่ */
export function buildTimeline(order: TimelineSource, audits: readonly AuditEntry[]): TimelineEvent[] {
  const events: TimelineEvent[] = [{ at: order.createdAt, label: 'ลูกค้าสั่งซื้อ' }];
  const firstAudit = (action: string) =>
    audits
      .filter((a) => a.action === action)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];

  if (order.slipPath) {
    events.push({
      at: order.transferAt ?? order.createdAt,
      label: 'ลูกค้าแนบสลิป',
      detail: order.transferAt ? 'เวลาโอนตามที่ลูกค้ากรอก' : undefined,
    });
  }
  if (order.verifiedAt) {
    events.push({
      at: order.verifiedAt,
      label: 'ยืนยันเงินเข้าแล้ว',
      detail: order.bankRef ? `เลขอ้างอิง ${order.bankRef}` : undefined,
    });
  }
  if (order.status === 'rejected') {
    events.push({
      at: firstAudit('admin.order.reject')?.createdAt ?? order.updatedAt,
      label: 'ปฏิเสธ',
      detail: order.rejectReason ?? undefined,
    });
  }
  if (order.deliveredAt) events.push({ at: order.deliveredAt, label: 'บันทึกว่าส่งไฟล์แล้ว' });
  if (order.status === 'cancelled') {
    events.push({ at: order.updatedAt, label: 'ยกเลิกอัตโนมัติ', detail: 'ไม่ได้โอนภายในเวลาที่กำหนด' });
  }
  for (const note of audits.filter((a) => a.action === 'admin.order.note')) {
    events.push({ at: note.createdAt, label: 'แก้โน้ตแอดมิน' });
  }

  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => Date.parse(a.event.at) - Date.parse(b.event.at) || a.index - b.index)
    .map(({ event }) => event);
}
