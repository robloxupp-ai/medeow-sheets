import type { APIRoute } from 'astro';
import { guardAdminForm } from '../../../../lib/admin/request-guard';
import { uploadProductImage } from '../../../../lib/admin/products/repository.server';
import { imageUploadFormSchema, PRODUCT_IMAGE_MAX_BYTES } from '../../../../lib/admin/products/schemas';
import { recordAdminAction } from '../../../../lib/admin/audit.server';
import { checkUploadedFile, IMAGE_TYPES } from '../../../../lib/security/files';
import { formError, formSuccess } from '../../../../lib/security/guard';

/**
 * POST /api/admin/products/images  อัปโหลดรูปปก/ภาพหน้าจอสินค้า (multipart: file, kind=cover|screenshot)
 *
 * - ตรวจชนิดจากเนื้อไฟล์จริง (magic bytes) รับเฉพาะ JPEG / PNG / WebP ไม่เกิน 3 MB
 *   (ไม่เชื่อนามสกุลหรือชนิดที่เบราว์เซอร์บอก)
 * - ตั้งชื่อไฟล์สุ่มใหม่ทุกครั้ง: products/ปี/เดือน/uuid.นามสกุลตามชนิดจริง
 * - อัปโหลดด้วย session ของแอดมิน (storage RLS ยอมเฉพาะ is_admin()) เข้า bucket product-images (สาธารณะ)
 * - ตอบที่อยู่ public กลับไปให้หน้าแก้สินค้าใส่ในช่องรูป (ยังไม่บันทึกลงสินค้าจนกว่าจะกดบันทึกสินค้า)
 */
export const prerender = false;

/** ไฟล์ 3 MB + ส่วนหัวของ multipart */
const MAX_BODY_BYTES = PRODUCT_IMAGE_MAX_BYTES + 64 * 1024;

export const POST: APIRoute = async ({ request, locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') return formError(401, 'กรุณาล็อกอินใหม่อีกครั้ง');

  const guarded = await guardAdminForm(request, imageUploadFormSchema, { maxBodyBytes: MAX_BODY_BYTES });
  if (!guarded.ok) return guarded.response;

  const check = await checkUploadedFile(guarded.data.file, {
    allowedTypes: IMAGE_TYPES,
    maxBytes: PRODUCT_IMAGE_MAX_BYTES,
  });
  if (!check.ok) return formError(400, check.error, { file: check.error });

  try {
    const { path, publicUrl } = await uploadProductImage(admin.supabase, guarded.data.file as Blob, check.type);
    let auditFailed = false;
    try {
      await recordAdminAction(
        admin.supabase,
        'admin.product.image_upload',
        { path, kind: guarded.data.kind, type: check.type, size: check.size },
        { table: 'storage.product-images', id: path.slice(0, 100) },
      );
    } catch (error) {
      auditFailed = true;
      console.error('[admin/products] image audit failed:', error instanceof Error ? error.message : error);
    }
    return formSuccess('อัปโหลดรูปแล้ว อย่าลืมกดบันทึกสินค้า', {
      data: { url: publicUrl, audit: auditFailed ? 'failed' : 'ok' },
    });
  } catch (error) {
    console.error('[admin/products] image upload failed:', error instanceof Error ? error.message : error);
    return formError(503, 'อัปโหลดรูปไม่สำเร็จ ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง');
  }
};
