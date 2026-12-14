-- =============================================================================
-- Medeow Sheets: Storage buckets และสิทธิ์ไฟล์
--
--   slips          (ส่วนตัว)   สลิปโอนเงินของลูกค้า  รูป jpg/png/webp ไม่เกิน 5 MB
--   quote-files    (ส่วนตัว)   ไฟล์แนบขอใบเสนอราคา   รูป + xlsx/csv/pdf ไม่เกิน 10 MB
--   product-images (สาธารณะ)  รูปสินค้า              รูปไม่เกิน 3 MB
--
-- ลูกค้าไม่ได้ล็อกอิน จึงไม่มี policy ให้ anon อัปโหลด:
--   เซิร์ฟเวอร์ตรวจคำขอแล้วออก "signed upload URL" (ด้วย service_role) ให้อัปโหลดไฟล์เดียวตาม path ที่กำหนด
-- การเปิดดูไฟล์ใน bucket ส่วนตัว: แอดมินขอ signed URL อายุสั้นเท่านั้น
-- bucket สาธารณะเปิดรูปผ่าน public URL ได้เลย จึงไม่ต้องมี policy select ให้ anon
--   (ถ้าใส่ จะทำให้ใครก็ list รายชื่อไฟล์ทั้งหมดได้)
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('slips', 'slips', false, 5242880,
    array['image/jpeg', 'image/png', 'image/webp']),
  ('quote-files', 'quote-files', false, 10485760,
    array[
      'image/jpeg', 'image/png', 'image/webp',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', -- .xlsx
      'text/csv',                                                          -- .csv
      'application/pdf'                                                    -- .pdf
    ]),
  ('product-images', 'product-images', true, 3145728,
    array['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;


-- แอดมิน (aal2) จัดการไฟล์ได้ทั้ง 3 bucket
-- ไม่มี policy อื่น = anon/ผู้ใช้ทั่วไป อ่าน/list/อัปโหลด/แก้/ลบ ไฟล์ผ่าน API ไม่ได้
create policy medeow_storage_admin_select on storage.objects
  for select to authenticated
  using (
    bucket_id in ('slips', 'quote-files', 'product-images')
    and (select public.is_admin())
  );

create policy medeow_storage_admin_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('slips', 'quote-files', 'product-images')
    and (select public.is_admin())
  );

create policy medeow_storage_admin_update on storage.objects
  for update to authenticated
  using (
    bucket_id in ('slips', 'quote-files', 'product-images')
    and (select public.is_admin())
  )
  with check (
    bucket_id in ('slips', 'quote-files', 'product-images')
    and (select public.is_admin())
  );

create policy medeow_storage_admin_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('slips', 'quote-files', 'product-images')
    and (select public.is_admin())
  );
