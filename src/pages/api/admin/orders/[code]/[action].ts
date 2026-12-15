import type { APIRoute } from 'astro';
import type { z } from 'zod';
import { guardAdminForm } from '../../../../../lib/admin/request-guard';
import {
  adminOrderCodeSchema,
  deliverFormSchema,
  noteFormSchema,
  rejectFormSchema,
  verifyFormSchema,
} from '../../../../../lib/admin/orders/schemas';
import { createAdminOrderRepository } from '../../../../../lib/admin/orders/repository.server';
import {
  saveAdminNote,
  transitionErrorMessage,
  transitionOrder,
  type TransitionInput,
} from '../../../../../lib/admin/orders/service';
import { formError, formSuccess } from '../../../../../lib/security/guard';

/**
 * POST /api/admin/orders/[code]/verify   ยืนยันเงินเข้า (ต้องมีเลขอ้างอิงจากแอปธนาคาร) slip_uploaded → verified
 * POST /api/admin/orders/[code]/reject   ปฏิเสธ (ต้องมีเหตุผล)                           slip_uploaded → rejected
 * POST /api/admin/orders/[code]/deliver  บันทึกว่าส่งไฟล์แล้ว                              verified → delivered
 * POST /api/admin/orders/[code]/note     บันทึกโน้ตแอดมิน (ไม่เปลี่ยนสถานะ)
 *
 * - middleware ตรวจแล้วว่าเป็นแอดมินเต็มขั้น (aal2 + is_admin()) และ Origin เป็นเว็บเราเอง ไม่ผ่าน = 401/403
 * - guardAdminForm: ADMIN_LIMITER + ขนาดคำขอ + zod (ทุกฟอร์มต้องมี confirm=yes จากกล่องยืนยัน)
 * - อ่าน/แก้ด้วย session ของแอดมิน (RLS ตรวจซ้ำ) อัปเดตแบบ WHERE status = สถานะเดิม และบันทึก audit_log
 * - คำตอบไม่มีลิงก์ทำสำเนา และไม่บอกรายละเอียดภายใน (กติกาข้อ 10)
 */
export const prerender = false;

const ACTIONS = ['verify', 'reject', 'deliver', 'note'] as const;
type Action = (typeof ACTIONS)[number];

const SUCCESS_MESSAGES: Record<Action, string> = {
  verify: 'ยืนยันเงินเข้าแล้ว ขั้นต่อไป: ส่งอีเมลลิงก์ทำสำเนา',
  reject: 'ปฏิเสธออร์เดอร์แล้ว อย่าลืมส่งอีเมลแจ้งลูกค้า',
  deliver: 'บันทึกว่าส่งไฟล์แล้ว',
  note: 'บันทึกโน้ตแล้ว',
};

const AUDIT_WARNING = ' (แต่บันทึกประวัติไม่สำเร็จ กรุณาจดไว้ในโน้ตว่าทำรายการนี้เมื่อไร)';
const UNAVAILABLE = 'ระบบขัดข้องชั่วคราว กรุณารีเฟรชหน้าเพื่อดูสถานะล่าสุด แล้วค่อยลองใหม่';

function isAction(value: string | undefined): value is Action {
  return (ACTIONS as readonly string[]).includes(value ?? '');
}

export const POST: APIRoute = async ({ request, params, locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') return formError(401, 'กรุณาล็อกอินใหม่อีกครั้ง');

  const code = adminOrderCodeSchema.safeParse(params.code);
  if (!code.success || !isAction(params.action)) return formError(404, 'ไม่พบรายการนี้');
  const action = params.action;

  const schema: z.ZodType = {
    verify: verifyFormSchema,
    reject: rejectFormSchema,
    deliver: deliverFormSchema,
    note: noteFormSchema,
  }[action];
  const guarded = await guardAdminForm(request, schema);
  if (!guarded.ok) return guarded.response;

  const repo = createAdminOrderRepository(admin.supabase);
  const done = (auditFailed: boolean) =>
    formSuccess(SUCCESS_MESSAGES[action] + (auditFailed ? AUDIT_WARNING : ''), {
      redirect: `/admin/orders/${code.data}?done=${action}${auditFailed ? '&audit=failed' : ''}`,
    });

  try {
    if (action === 'note') {
      const data = guarded.data as z.output<typeof noteFormSchema>;
      const result = await saveAdminNote(repo, code.data, data.note);
      if (!result.ok) return formError(404, 'ไม่พบออร์เดอร์นี้');
      return done(result.auditFailed);
    }

    let input: TransitionInput;
    if (action === 'verify') {
      input = { action, bankRef: (guarded.data as z.output<typeof verifyFormSchema>).bank_ref };
    } else if (action === 'reject') {
      input = { action, reason: (guarded.data as z.output<typeof rejectFormSchema>).reason };
    } else {
      input = { action };
    }

    const result = await transitionOrder(repo, code.data, input);
    if (result.ok) return done(result.auditFailed);

    const message = transitionErrorMessage(result);
    if (result.kind === 'not_found') return formError(404, message);
    if (result.kind === 'duplicate_bank_ref') return formError(409, message, { bank_ref: message });
    return formError(409, message);
  } catch (error) {
    console.error(`[admin/orders] ${action} failed:`, error instanceof Error ? error.message : error);
    return formError(503, UNAVAILABLE);
  }
};
