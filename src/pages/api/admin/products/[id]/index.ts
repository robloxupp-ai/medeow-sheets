import type { APIRoute } from 'astro';
import { handleProductSave } from '../../../../../lib/admin/products/api.server';
import { productIdSchema } from '../../../../../lib/admin/products/schemas';
import { formError } from '../../../../../lib/security/guard';

/**
 * POST /api/admin/products/[id]  บันทึกการแก้สินค้า
 * - กันบันทึกทับงานที่แก้จากอีกเครื่อง: ฟอร์มส่ง updated_at ตอนเปิดหน้า ไม่ตรง = 409
 * - ราคาที่แก้ใช้กับออร์เดอร์ใหม่เท่านั้น ออร์เดอร์เก่าใช้ amount_satang/product_name_snapshot ของตัวเอง
 */
export const prerender = false;

export const POST: APIRoute = async ({ request, params, locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') return formError(401, 'กรุณาล็อกอินใหม่อีกครั้ง');
  const id = productIdSchema.safeParse(params.id);
  if (!id.success) return formError(404, 'ไม่พบสินค้านี้');
  return handleProductSave(request, admin.supabase, { id: id.data });
};
