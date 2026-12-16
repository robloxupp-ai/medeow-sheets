import type { APIRoute } from 'astro';
import { handleProductSave } from '../../../../lib/admin/products/api.server';
import { formError } from '../../../../lib/security/guard';

/**
 * POST /api/admin/products  สร้างสินค้าใหม่ (ต่อท้ายลำดับ)
 * - middleware ตรวจแล้วว่าเป็นแอดมินเต็มขั้นและ Origin เป็นเว็บเรา
 * - guardAdminForm: ADMIN_LIMITER + ขนาดคำขอ + zod ตัวเดียวกับที่หน้าเว็บใช้ (createProductFormSchema)
 * - เขียนด้วย session ของแอดมิน (RLS ตรวจซ้ำ) + audit_log
 */
export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') return formError(401, 'กรุณาล็อกอินใหม่อีกครั้ง');
  return handleProductSave(request, admin.supabase, null);
};
