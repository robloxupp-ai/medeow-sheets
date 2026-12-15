import { describe, expect, it } from 'vitest';
import type { OrderStatus } from '../../src/lib/orders/format';
import {
  buildTimeline,
  planOrdersPage,
  saveAdminNote,
  transitionErrorMessage,
  transitionOrder,
  type AdminOrderRepository,
  type StatusPatch,
} from '../../src/lib/admin/orders/service';
import {
  bankRefSchema,
  deliverFormSchema,
  noteFormSchema,
  parseOrdersListQuery,
  parseSearch,
  rejectFormSchema,
  verifyFormSchema,
} from '../../src/lib/admin/orders/schemas';
import {
  amountMismatchEmail,
  deliveryEmail,
  gmailComposeUrl,
  mailtoUrl,
  paymentNotFoundEmail,
} from '../../src/lib/admin/orders/email-templates';

/* ---------------------------------------------------------------------------
 * ฐานข้อมูลปลอม: ทำตัวเหมือนของจริงในจุดที่เทสต์ต้องใช้
 *   - UPDATE ... WHERE code = ? AND status = from (ไม่ตรง = ไม่มีแถวถูกแก้)
 *   - unique index ของ bank_ref
 * ------------------------------------------------------------------------- */

interface Row {
  code: string;
  status: OrderStatus;
  bankRef: string | null;
  verifiedAt: string | null;
  deliveredAt: string | null;
  rejectReason: string | null;
  adminNote: string | null;
}

function fakeRepo(rows: Array<Partial<Row> & { code: string; status: OrderStatus }>) {
  const state = new Map<string, Row>(
    rows.map((r) => [
      r.code,
      { bankRef: null, verifiedAt: null, deliveredAt: null, rejectReason: null, adminNote: null, ...r },
    ]),
  );
  const audits: Array<{ action: string; code: string; detail: Record<string, unknown> }> = [];
  let failAudits = 0;
  /** เรียกก่อน update ครั้งถัดไป (จำลองอีกเครื่องกดพร้อมกัน) */
  let beforeUpdate: (() => void) | null = null;

  const repo: AdminOrderRepository = {
    async getStatus(code) {
      return state.get(code)?.status ?? null;
    },
    async findCodeByBankRef(bankRef, exceptCode) {
      for (const row of state.values()) if (row.bankRef === bankRef && row.code !== exceptCode) return row.code;
      return null;
    },
    async updateStatus(code, from, patch: StatusPatch) {
      beforeUpdate?.();
      beforeUpdate = null;
      const row = state.get(code);
      if (!row || row.status !== from) return 'stale';
      if (patch.status === 'verified') {
        for (const other of state.values()) {
          if (other.code !== code && other.bankRef === patch.bankRef) return 'duplicate_bank_ref';
        }
        Object.assign(row, { status: 'verified', bankRef: patch.bankRef, verifiedAt: patch.verifiedAt });
      } else if (patch.status === 'rejected') {
        Object.assign(row, { status: 'rejected', rejectReason: patch.rejectReason });
      } else {
        // CHECK ของตารางจริง: delivered ต้องมี verified_at
        if (!row.verifiedAt) throw new Error('check constraint orders_verified_has_time');
        Object.assign(row, { status: 'delivered', deliveredAt: patch.deliveredAt });
      }
      return 'updated';
    },
    async saveNote(code, note) {
      const row = state.get(code);
      if (!row) return false;
      row.adminNote = note;
      return true;
    },
    async audit(action, code, detail) {
      if (failAudits > 0) {
        failAudits -= 1;
        throw new Error('audit down');
      }
      audits.push({ action, code, detail });
    },
  };

  return {
    repo,
    state,
    audits,
    failNextAudits(n: number) {
      failAudits = n;
    },
    onNextUpdate(fn: () => void) {
      beforeUpdate = fn;
    },
  };
}

const NOW = () => new Date('2026-12-15T05:00:00Z');
const verify = (bankRef: string) => ({ action: 'verify' as const, bankRef });

describe('เปลี่ยนสถานะได้เฉพาะตามลำดับ', () => {
  it('slip_uploaded → verified (มีเลขอ้างอิง + เวลา) และบันทึก audit_log', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    const result = await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
    expect(result).toEqual({ ok: true, status: 'verified', auditFailed: false });
    expect(db.state.get('MS-AAAAA')).toMatchObject({
      status: 'verified',
      bankRef: 'REF12345',
      verifiedAt: '2026-12-15T05:00:00.000Z',
    });
    expect(db.audits).toEqual([
      {
        action: 'admin.order.verify',
        code: 'MS-AAAAA',
        detail: { from: 'slip_uploaded', to: 'verified', bank_ref: 'REF12345' },
      },
    ]);
  });

  it.each<[OrderStatus]>([['awaiting_payment'], ['verified'], ['delivered'], ['rejected'], ['cancelled']])(
    'verify จากสถานะ %s ไม่ได้ (ไม่แก้แถว ไม่บันทึก audit)',
    async (status) => {
      const db = fakeRepo([{ code: 'MS-AAAAA', status }]);
      const result = await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
      expect(result).toEqual({ ok: false, kind: 'wrong_status', current: status });
      expect(db.state.get('MS-AAAAA')?.status).toBe(status);
      expect(db.state.get('MS-AAAAA')?.bankRef).toBeNull();
      expect(db.audits).toHaveLength(0);
    },
  );

  it.each<[OrderStatus]>([['awaiting_payment'], ['verified'], ['delivered'], ['cancelled'], ['rejected']])(
    'reject จากสถานะ %s ไม่ได้',
    async (status) => {
      const db = fakeRepo([{ code: 'MS-AAAAA', status }]);
      const result = await transitionOrder(db.repo, 'MS-AAAAA', { action: 'reject', reason: 'ยอดไม่ตรง' }, NOW);
      expect(result).toMatchObject({ ok: false, kind: 'wrong_status', current: status });
      expect(db.state.get('MS-AAAAA')?.status).toBe(status);
    },
  );

  it('slip_uploaded → rejected พร้อมเหตุผล', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    const result = await transitionOrder(db.repo, 'MS-AAAAA', { action: 'reject', reason: 'ไม่พบเงินเข้า' }, NOW);
    expect(result).toMatchObject({ ok: true, status: 'rejected' });
    expect(db.state.get('MS-AAAAA')).toMatchObject({ status: 'rejected', rejectReason: 'ไม่พบเงินเข้า' });
    expect(db.audits[0]).toMatchObject({ action: 'admin.order.reject', detail: { from: 'slip_uploaded', to: 'rejected' } });
  });

  it('ไม่พบออร์เดอร์ → not_found', async () => {
    const db = fakeRepo([]);
    expect(await transitionOrder(db.repo, 'MS-ZZZZZ', { action: 'deliver' }, NOW)).toEqual({
      ok: false,
      kind: 'not_found',
    });
  });

  it('กดซ้ำ: ครั้งที่ 2 ได้ "สถานะเปลี่ยนไปแล้ว" และไม่บันทึก audit ซ้ำ', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
    const second = await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
    expect(second).toEqual({ ok: false, kind: 'wrong_status', current: 'verified' });
    expect(db.audits).toHaveLength(1);
  });

  it('กดพร้อมกันสองเครื่อง: อีกเครื่องเปลี่ยนสถานะไปก่อน update → WHERE status ไม่ตรง ไม่ทับกัน', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    // เครื่อง A อ่านสถานะได้ slip_uploaded แล้ว แต่เครื่อง B ปฏิเสธไปก่อนที่ A จะ update
    db.onNextUpdate(() => {
      const row = db.state.get('MS-AAAAA')!;
      row.status = 'rejected';
      row.rejectReason = 'ไม่พบเงินเข้า';
    });
    const result = await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
    expect(result).toEqual({ ok: false, kind: 'wrong_status', current: 'rejected' });
    expect(db.state.get('MS-AAAAA')).toMatchObject({ status: 'rejected', bankRef: null });
    expect(db.audits).toHaveLength(0);
  });

  it('ข้อความแจ้งเมื่อสถานะผิดบอกสถานะปัจจุบันเป็นภาษาไทย', () => {
    expect(transitionErrorMessage({ ok: false, kind: 'wrong_status', current: 'delivered' })).toContain('ส่งไฟล์แล้ว');
  });
});

describe('deliver ก่อน verify ไม่ได้', () => {
  it.each<[OrderStatus]>([['awaiting_payment'], ['slip_uploaded'], ['rejected'], ['cancelled'], ['delivered']])(
    'deliver จากสถานะ %s ไม่ได้',
    async (status) => {
      const db = fakeRepo([{ code: 'MS-AAAAA', status }]);
      const result = await transitionOrder(db.repo, 'MS-AAAAA', { action: 'deliver' }, NOW);
      expect(result).toEqual({ ok: false, kind: 'wrong_status', current: status });
      expect(db.state.get('MS-AAAAA')?.deliveredAt).toBeNull();
      expect(db.audits).toHaveLength(0);
    },
  );

  it('verified → delivered ได้ และ audit ไม่มีลิงก์ทำสำเนา', async () => {
    const db = fakeRepo([
      { code: 'MS-AAAAA', status: 'verified', bankRef: 'REF1', verifiedAt: '2026-12-15T04:00:00.000Z' },
    ]);
    const result = await transitionOrder(db.repo, 'MS-AAAAA', { action: 'deliver' }, NOW);
    expect(result).toMatchObject({ ok: true, status: 'delivered' });
    expect(db.state.get('MS-AAAAA')?.deliveredAt).toBe('2026-12-15T05:00:00.000Z');
    expect(db.audits).toEqual([
      { action: 'admin.order.deliver', code: 'MS-AAAAA', detail: { from: 'verified', to: 'delivered' } },
    ]);
    expect(JSON.stringify(db.audits)).not.toMatch(/docs\.google\.com|https?:/);
  });

  it('ลำดับเต็ม: slip_uploaded → verify → deliver สำเร็จ', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    expect(await transitionOrder(db.repo, 'MS-AAAAA', verify('REF9999'), NOW)).toMatchObject({ ok: true });
    expect(await transitionOrder(db.repo, 'MS-AAAAA', { action: 'deliver' }, NOW)).toMatchObject({ ok: true });
    expect(db.audits.map((a) => a.action)).toEqual(['admin.order.verify', 'admin.order.deliver']);
  });
});

describe('bank_ref ซ้ำไม่ได้', () => {
  it('เลขอ้างอิงที่ใช้กับออร์เดอร์อื่นแล้ว → ปฏิเสธ และบอกเลขออร์เดอร์นั้น', async () => {
    const db = fakeRepo([
      { code: 'MS-AAAAA', status: 'delivered', bankRef: 'KB2026121512345', verifiedAt: '2026-12-14T00:00:00Z' },
      { code: 'MS-BBBBB', status: 'slip_uploaded' },
    ]);
    const result = await transitionOrder(db.repo, 'MS-BBBBB', verify('KB2026121512345'), NOW);
    expect(result).toEqual({ ok: false, kind: 'duplicate_bank_ref', otherCode: 'MS-AAAAA' });
    expect(db.state.get('MS-BBBBB')).toMatchObject({ status: 'slip_uploaded', bankRef: null });
    expect(db.audits).toHaveLength(0);
    if (!result.ok) expect(transitionErrorMessage(result)).toContain('MS-AAAAA');
  });

  it('ชนกันจังหวะเดียวกัน (unique index ของฐานข้อมูลจับได้) → duplicate_bank_ref', async () => {
    const db = fakeRepo([
      { code: 'MS-AAAAA', status: 'slip_uploaded' },
      { code: 'MS-BBBBB', status: 'slip_uploaded' },
    ]);
    // ตอนเช็กก่อนยังไม่ซ้ำ แต่อีกเครื่องยืนยัน MS-AAAAA ด้วยเลขเดียวกันก่อน update
    db.onNextUpdate(() => {
      Object.assign(db.state.get('MS-AAAAA')!, { status: 'verified', bankRef: 'REF5555', verifiedAt: 'x' });
    });
    const result = await transitionOrder(db.repo, 'MS-BBBBB', verify('REF5555'), NOW);
    expect(result).toEqual({ ok: false, kind: 'duplicate_bank_ref', otherCode: 'MS-AAAAA' });
    expect(db.state.get('MS-BBBBB')?.status).toBe('slip_uploaded');
  });

  it('เลขที่พิมพ์ต่างกันแค่เว้นวรรค/ตัวเล็ก ถือว่าเลขเดียวกัน', () => {
    expect(bankRefSchema.parse(' kb 2026-1215 ')).toBe('KB2026-1215');
    expect(bankRefSchema.parse('KB20261215')).toBe('KB20261215');
  });

  it('เลขอ้างอิงผิดรูปหรือว่าง → zod ปฏิเสธ', () => {
    for (const bad of ['', 'ab', 'เลขไทย1234', 'REF<script>', 'A'.repeat(51), 123, null]) {
      expect(bankRefSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('audit_log', () => {
  it('บันทึก audit ไม่ได้ → ลองใหม่ 1 ครั้ง', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    db.failNextAudits(1);
    const result = await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
    expect(result).toEqual({ ok: true, status: 'verified', auditFailed: false });
    expect(db.audits).toHaveLength(1);
  });

  it('ล้มเหลวทั้ง 2 ครั้ง → สถานะเปลี่ยนแล้ว แต่แจ้งแอดมินว่าบันทึกประวัติไม่สำเร็จ', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'slip_uploaded' }]);
    db.failNextAudits(2);
    const result = await transitionOrder(db.repo, 'MS-AAAAA', verify('REF12345'), NOW);
    expect(result).toEqual({ ok: true, status: 'verified', auditFailed: true });
  });

  it('โน้ต: บันทึก audit แค่ความยาว ไม่เก็บเนื้อหา', async () => {
    const db = fakeRepo([{ code: 'MS-AAAAA', status: 'delivered' }]);
    const note = 'ลูกค้าโอนเกิน 10 บาท คืนแล้ว';
    expect(await saveAdminNote(db.repo, 'MS-AAAAA', note)).toEqual({ ok: true, auditFailed: false });
    expect(db.state.get('MS-AAAAA')?.adminNote).toBe(note);
    expect(db.audits).toEqual([{ action: 'admin.order.note', code: 'MS-AAAAA', detail: { length: note.length } }]);
    expect(JSON.stringify(db.audits)).not.toContain('คืนแล้ว');
    // โน้ตว่าง = ลบโน้ต
    await saveAdminNote(db.repo, 'MS-AAAAA', '');
    expect(db.state.get('MS-AAAAA')?.adminNote).toBeNull();
  });
});

describe('ฟอร์ม (zod): ทุกปุ่มต้องยืนยัน', () => {
  it('ไม่มี confirm=yes → ปฏิเสธทุกฟอร์ม', () => {
    expect(verifyFormSchema.safeParse({ bank_ref: 'REF12345' }).success).toBe(false);
    expect(rejectFormSchema.safeParse({ reason: 'not_found', detail: '' }).success).toBe(false);
    expect(deliverFormSchema.safeParse({}).success).toBe(false);
    expect(deliverFormSchema.safeParse({ confirm: 'no' }).success).toBe(false);
    expect(noteFormSchema.safeParse({ note: 'x' }).success).toBe(false);
    expect(deliverFormSchema.safeParse({ confirm: 'yes' }).success).toBe(true);
  });

  it('reject: ต้องมีเหตุผล "อื่นๆ" ต้องพิมพ์เอง', () => {
    expect(rejectFormSchema.safeParse({ reason: '', detail: '', confirm: 'yes' }).success).toBe(false);
    expect(rejectFormSchema.safeParse({ reason: 'other', detail: '  ', confirm: 'yes' }).success).toBe(false);
    expect(rejectFormSchema.parse({ reason: 'other', detail: 'สลิปเป็นของร้านอื่น', confirm: 'yes' })).toEqual({
      reason: 'สลิปเป็นของร้านอื่น',
    });
    expect(rejectFormSchema.parse({ reason: 'amount_mismatch', detail: 'ได้รับ ฿150.00', confirm: 'yes' }).reason).toBe(
      'ยอดเงินที่ได้รับไม่ตรงกับยอดที่ต้องโอน (ได้รับ ฿150.00)',
    );
  });
});

describe('รายการออร์เดอร์', () => {
  it('แบ่งหน้า: กลุ่มรอตรวจก่อน แล้วต่อด้วยกลุ่มที่เหลือ', () => {
    // รอตรวจ 30 รายการ หน้าละ 25
    expect(planOrdersPage(1, 30)).toEqual({ first: { from: 0, to: 24 }, rest: null });
    expect(planOrdersPage(2, 30)).toEqual({ first: { from: 25, to: 29 }, rest: { from: 0, to: 19 } });
    expect(planOrdersPage(3, 30)).toEqual({ first: null, rest: { from: 20, to: 44 } });
    // ไม่มีรอตรวจ
    expect(planOrdersPage(1, 0)).toEqual({ first: null, rest: { from: 0, to: 24 } });
    // รอตรวจพอดี 25
    expect(planOrdersPage(1, 25)).toEqual({ first: { from: 0, to: 24 }, rest: null });
    expect(planOrdersPage(2, 25)).toEqual({ first: null, rest: { from: 0, to: 24 } });
  });

  it('ค้นหา: อีเมล/เลขออร์เดอร์ และ escape อักขระพิเศษของ LIKE', () => {
    expect(parseSearch('MS-7k3q9')).toEqual({ search: { kind: 'code', pattern: '%MS-7K3Q9%' }, invalid: false });
    expect(parseSearch('Name_1@Gmail.com')).toEqual({
      search: { kind: 'email', pattern: '%name\\_1@gmail.com%' },
      invalid: false,
    });
    expect(parseSearch('')).toEqual({ search: null, invalid: false });
    expect(parseSearch('a,b),status.eq.x').invalid).toBe(true);
    expect(parseSearch('50%').invalid).toBe(true);
  });

  it('query string ผิดรูป → ใช้ค่าเริ่มต้น', () => {
    const q = parseOrdersListQuery(new URLSearchParams('status=hacked&page=-3'));
    expect(q.status).toBe('all');
    expect(q.page).toBe(1);
    expect(parseOrdersListQuery(new URLSearchParams('status=slip_uploaded&page=2'))).toMatchObject({
      status: 'slip_uploaded',
      page: 2,
    });
  });
});

describe('ไทม์ไลน์', () => {
  it('เรียงตามเวลา รวมเวลาจากคอลัมน์และ audit_log', () => {
    const events = buildTimeline(
      {
        status: 'delivered',
        createdAt: '2026-12-15T01:00:00Z',
        updatedAt: '2026-12-15T05:00:00Z',
        transferAt: '2026-12-15T01:10:00Z',
        slipPath: 'x/slip.jpg',
        verifiedAt: '2026-12-15T02:00:00Z',
        deliveredAt: '2026-12-15T03:00:00Z',
        bankRef: 'REF1',
        rejectReason: null,
      },
      [{ action: 'admin.order.note', createdAt: '2026-12-15T02:30:00Z' }],
    );
    expect(events.map((e) => e.label)).toEqual([
      'ลูกค้าสั่งซื้อ',
      'ลูกค้าแนบสลิป',
      'ยืนยันเงินเข้าแล้ว',
      'แก้โน้ตแอดมิน',
      'บันทึกว่าส่งไฟล์แล้ว',
    ]);
  });
});

describe('แม่แบบอีเมล', () => {
  const order = { customerName: 'สมชาย', customerEmail: 'somchai@example.com', productName: 'ชุดรวม 3 ชิ้น', code: 'MS-AAAAA' };

  it('อีเมลส่งไฟล์: เติมชื่อ สินค้า เลขออร์เดอร์ ทุกลิงก์ในชุด และลิงก์วิธีรับไฟล์', () => {
    const draft = deliveryEmail(
      order,
      [
        { name: 'รายงานประจำสัปดาห์', url: 'https://docs.google.com/spreadsheets/d/AAA/copy' },
        { name: 'ติดตามงานทีม', url: 'https://docs.google.com/spreadsheets/d/BBB/copy' },
      ],
      'https://shop.example/how-to-get',
    );
    expect(draft.to).toBe('somchai@example.com');
    expect(draft.subject).toContain('MS-AAAAA');
    for (const text of ['คุณสมชาย', 'ชุดรวม 3 ชิ้น', 'MS-AAAAA', '/d/AAA/copy', '/d/BBB/copy', 'https://shop.example/how-to-get']) {
      expect(draft.body).toContain(text);
    }
  });

  it('อีเมลแจ้งปัญหาไม่มีลิงก์ทำสำเนา', () => {
    for (const draft of [amountMismatchEmail(order, '฿199.37'), paymentNotFoundEmail(order, '฿199.37')]) {
      expect(draft.body).toContain('฿199.37');
      expect(draft.body).not.toContain('docs.google.com');
    }
  });

  it('ลิงก์ Gmail/mailto เข้ารหัสข้อความถูกต้อง', () => {
    const draft = { to: 'a+b@example.com', subject: 'หัว & เรื่อง', body: 'บรรทัด1\nบรรทัด2' };
    const gmail = new URL(gmailComposeUrl(draft));
    expect(gmail.hostname).toBe('mail.google.com');
    expect(gmail.searchParams.get('to')).toBe('a+b@example.com');
    expect(gmail.searchParams.get('su')).toBe('หัว & เรื่อง');
    expect(gmail.searchParams.get('body')).toBe('บรรทัด1\nบรรทัด2');
    expect(mailtoUrl(draft)).toMatch(/^mailto:a%2Bb%40example\.com\?subject=/);
  });
});
