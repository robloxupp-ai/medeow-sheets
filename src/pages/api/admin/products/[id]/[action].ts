import type { APIRoute } from 'astro';
import { z } from 'zod';
import { guardAdminForm } from '../../../../../lib/admin/request-guard';
import { AUDIT_WARNING, PRODUCT_UNAVAILABLE } from '../../../../../lib/admin/products/api.server';
import { createAdminProductRepository } from '../../../../../lib/admin/products/repository.server';
import { moveFormSchema, productIdSchema, secretFormSchema } from '../../../../../lib/admin/products/schemas';
import { moveProduct, saveProductSecret } from '../../../../../lib/admin/products/service';
import { formError, formSuccess } from '../../../../../lib/security/guard';

/**
 * POST /api/admin/products/[id]/move           เลื่อนลำดับขึ้น/ลง (direction=up|down)
 * POST /api/admin/products/[id]/secret         บันทึกลิงก์ทำสำเนา (ลับ) ลง product_secrets
 * POST /api/admin/products/[id]/secret-reveal  ขอดูลิงก์ทำสำเนาเต็ม (ตอนกดปุ่ม "แสดง"/"คัดลอก")
 *
 * - middleware ตรวจแล้วว่าเป็นแอดมินเต็มขั้น (aal2 + is_admin()) และ Origin เป็นเว็บเราเอง
 * - ทุกคำสั่งใช้ session ของแอดมิน (RLS ของ product_secrets ยอมเฉพาะ is_admin())
 * - ลิงก์ทำสำเนาไม่อยู่ใน HTML ของหน้าแก้สินค้า (แสดงแบบซ่อนบางส่วน) โหลดเต็มเฉพาะตอนกดปุ่ม
 *   และ audit_log บันทึกว่ามีคนเปิดดู/เปลี่ยน แต่ไม่เก็บตัวลิงก์
 */
export const prerender = false;

const ACTIONS = ['move', 'secret', 'secret-reveal'] as const;
type Action = (typeof ACTIONS)[number];

const isAction = (value: string | undefined): value is Action => (ACTIONS as readonly string[]).includes(value ?? '');

export const POST: APIRoute = async ({ request, params, locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') return formError(401, 'กรุณาล็อกอินใหม่อีกครั้ง');
  const id = productIdSchema.safeParse(params.id);
  if (!id.success || !isAction(params.action)) return formError(404, 'ไม่พบรายการนี้');
  const action = params.action;
  const repo = createAdminProductRepository(admin.supabase);

  try {
    if (action === 'move') {
      const guarded = await guardAdminForm(request, moveFormSchema);
      if (!guarded.ok) return guarded.response;
      const result = await moveProduct(repo, id.data, guarded.data.direction);
      if (!result.ok) {
        return result.kind === 'not_found'
          ? formError(404, 'ไม่พบสินค้านี้')
          : formError(409, 'ลำดับเพิ่งถูกเปลี่ยนจากอีกเครื่อง กรุณารีเฟรชหน้าแล้วลองใหม่');
      }
      return formSuccess(result.moved ? 'เลื่อนลำดับแล้ว' : 'อยู่สุดแล้ว เลื่อนต่อไม่ได้', {
        data: { audit: result.auditFailed ? 'failed' : 'ok' },
      });
    }

    if (action === 'secret') {
      const guarded = await guardAdminForm(request, secretFormSchema);
      if (!guarded.ok) return guarded.response;
      const result = await saveProductSecret(repo, id.data, guarded.data.copy_url);
      if (!result.ok) return formError(404, 'ไม่พบสินค้านี้');
      const query = new URLSearchParams({ secret: result.changed ? 'saved' : 'unchanged' });
      if (result.auditFailed) query.set('audit', 'failed');
      return formSuccess((result.changed ? 'บันทึกลิงก์ทำสำเนาแล้ว' : 'ลิงก์เหมือนเดิม') + (result.auditFailed ? AUDIT_WARNING : ''), {
        redirect: `/admin/products/${id.data}?${query.toString()}#secret`,
      });
    }

    // secret-reveal
    const guarded = await guardAdminForm(request, z.object({}).loose());
    if (!guarded.ok) return guarded.response;
    const product = await repo.getProduct(id.data);
    if (!product) return formError(404, 'ไม่พบสินค้านี้');
    const url = await repo.getSecret(id.data);
    if (!url) return formError(404, 'สินค้านี้ยังไม่มีลิงก์ทำสำเนา');
    // เปิดดูลิงก์ลับ = บันทึกประวัติ (ไม่เก็บตัวลิงก์) ถ้าบันทึกไม่ได้ ไม่ให้ดู
    await repo.audit('admin.product.secret_reveal', id.data, { slug: product.slug });
    return formSuccess('ok', { data: { url } });
  } catch (error) {
    console.error(`[admin/products] ${action} failed:`, error instanceof Error ? error.message : error);
    return formError(503, PRODUCT_UNAVAILABLE);
  }
};
