/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!
 * ============================================================================
 * ส่วนที่ API สินค้าใช้ร่วมกัน (สร้าง/แก้สินค้า)
 */
import { fieldErrorsByPath } from '../form-fields';
import { guardAdminForm } from '../request-guard';
import { formError, formSuccess } from '../../security/guard';
import { createAdminProductRepository } from './repository.server';
import { createProductFormSchema, productImageBase } from './schemas';
import { saveErrorMessage, saveProduct } from './service';

/** ฟอร์มสินค้ามีรายละเอียด + รายการหลายช่อง (ภาษาไทย 3 ไบต์/ตัว) จึงให้ใหญ่กว่าฟอร์มหลังบ้านทั่วไป */
export const PRODUCT_FORM_MAX_BYTES = 256 * 1024;

export const PRODUCT_UNAVAILABLE = 'ระบบขัดข้องชั่วคราว ยังไม่ได้บันทึก กรุณาลองใหม่อีกครั้งในอีกสักครู่';
export const AUDIT_WARNING = ' (แต่บันทึกประวัติไม่สำเร็จ กรุณาจดไว้ว่าแก้อะไรเมื่อไร)';

export function getProductImageBase(): string | null {
  return productImageBase(import.meta.env.PUBLIC_SUPABASE_URL);
}

export async function handleProductSave(
  request: Request,
  supabase: Parameters<typeof createAdminProductRepository>[0],
  target: { id: string } | null,
): Promise<Response> {
  const guarded = await guardAdminForm(request, createProductFormSchema(getProductImageBase()), {
    maxBodyBytes: PRODUCT_FORM_MAX_BYTES,
    fieldErrors: fieldErrorsByPath,
  });
  if (!guarded.ok) return guarded.response;

  try {
    const result = await saveProduct(createAdminProductRepository(supabase), guarded.data, target);
    if (!result.ok) {
      const { message, field } = saveErrorMessage(result);
      const status = result.kind === 'not_found' ? 404 : result.kind === 'stale' || result.kind === 'duplicate_slug' ? 409 : 400;
      return formError(status, message, field ? { [field]: message } : undefined);
    }
    const query = new URLSearchParams({ saved: result.changed ? (target ? 'updated' : 'created') : 'unchanged' });
    if (result.auditFailed) query.set('audit', 'failed');
    const message = result.changed ? 'บันทึกสินค้าแล้ว' : 'ไม่มีอะไรเปลี่ยน';
    return formSuccess(message + (result.auditFailed ? AUDIT_WARNING : ''), {
      redirect: `/admin/products/${result.id}?${query.toString()}`,
    });
  } catch (error) {
    console.error('[admin/products] save failed:', error instanceof Error ? error.message : error);
    return formError(503, PRODUCT_UNAVAILABLE);
  }
}
