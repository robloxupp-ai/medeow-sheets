// OrderRepository ปลอมในหน่วยความจำ ทำตัวเหมือนฐานข้อมูลจริงในจุดที่เทสต์ต้องใช้
// (unique ของ code, unique ของยอดเงินในออร์เดอร์ที่ค้าง, อัปเดตสลิปแบบมีเงื่อนไข)
import type {
  InsertOutcome,
  NewOrder,
  OrderRecord,
  OrderRepository,
  OrderSettings,
  ProductForSale,
  SlipUpdate,
} from '../../src/lib/orders/service';
import { PENDING_STATUSES } from '../../src/lib/orders/format';

export interface FakeState {
  products: Map<string, ProductForSale>;
  settings: OrderSettings;
  orders: (OrderRecord & { ipHash: string; customerName: string; productId: string })[];
  files: Map<string, Blob>;
  /** บังคับให้ insert ครั้งถัดๆ ไปชน unique (ทดสอบการลองใหม่) */
  forceInsertOutcomes: InsertOutcome[];
  insertCalls: NewOrder[];
}

export function createFakeRepo(now: () => Date = () => new Date('2026-12-15T03:00:00Z')) {
  const state: FakeState = {
    products: new Map(),
    settings: { shopOpen: true, deliveryPromise: '24 ชั่วโมง', orderExpiryHours: 24 },
    orders: [],
    files: new Map(),
    forceInsertOutcomes: [],
    insertCalls: [],
  };
  let seq = 0;

  const repo: OrderRepository = {
    async getProductForSale(slug) {
      return state.products.get(slug) ?? null;
    },
    async getOrderSettings() {
      return { ...state.settings };
    },
    async listPendingAmounts(min, max) {
      return state.orders
        .filter((o) => PENDING_STATUSES.includes(o.status) && o.amountSatang >= min && o.amountSatang <= max)
        .map((o) => o.amountSatang);
    },
    async countAwaitingByIp(ipHash) {
      return state.orders.filter((o) => o.ipHash === ipHash && o.status === 'awaiting_payment').length;
    },
    async insertOrder(order) {
      state.insertCalls.push(order);
      const forced = state.forceInsertOutcomes.shift();
      if (forced && forced !== 'ok') return forced;
      if (state.orders.some((o) => o.code === order.code)) return 'duplicate_code';
      if (
        state.orders.some(
          (o) => PENDING_STATUSES.includes(o.status) && o.amountSatang === order.amountSatang,
        )
      ) {
        return 'duplicate_amount';
      }
      seq += 1;
      state.orders.push({
        id: `order-${seq}`,
        code: order.code,
        accessTokenHash: order.accessTokenHash,
        productName: order.productName,
        productId: order.productId,
        amountSatang: order.amountSatang,
        customerName: order.customerName,
        customerEmail: order.customerEmail,
        ipHash: order.ipHash,
        status: 'awaiting_payment',
        slipPath: null,
        slipUploadCount: 0,
        transferAt: null,
        rejectReason: null,
        createdAt: now(),
      });
      return 'ok';
    },
    async findOrderByCode(code) {
      const found = state.orders.find((o) => o.code === code);
      return found ? { ...found } : null;
    },
    async uploadSlipFile(path, file) {
      state.files.set(path, file);
    },
    async removeSlipFile(path) {
      state.files.delete(path);
    },
    async recordSlip(orderId, expectedCount, update: SlipUpdate) {
      const order = state.orders.find((o) => o.id === orderId);
      if (!order || order.slipUploadCount !== expectedCount || !PENDING_STATUSES.includes(order.status)) {
        return false;
      }
      order.slipPath = update.slipPath;
      order.transferAt = update.transferAt;
      order.slipUploadCount = update.slipUploadCount;
      order.status = 'slip_uploaded';
      return true;
    },
    async cancelAwaitingCreatedBefore(before) {
      let count = 0;
      for (const order of state.orders) {
        if (order.status === 'awaiting_payment' && order.createdAt < before) {
          order.status = 'cancelled';
          count += 1;
        }
      }
      return count;
    },
  };

  return { repo, state };
}
