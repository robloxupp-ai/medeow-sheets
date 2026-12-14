-- =============================================================================
-- Medeow Sheets: โครงสร้างฐานข้อมูลหลัก
--   ตาราง, ข้อจำกัดข้อมูล (CHECK), trigger updated_at, ฟังก์ชัน is_admin(),
--   สิทธิ์ (GRANT) และ RLS ของทุกตาราง, ค่าเริ่มต้นของ settings
--
-- กติกา (ดู CLAUDE.md):
--   - ทุกตารางเปิด RLS เสมอ และทุกการเปลี่ยนโครงสร้างต้องเป็นไฟล์ใน supabase/migrations/
--   - ลูกค้าไม่ได้ล็อกอิน: การสร้างออร์เดอร์/ส่งฟอร์มทำผ่านโค้ดฝั่งเซิร์ฟเวอร์ด้วย service_role
--     หลังตรวจข้อมูลด้วย zod แล้วเท่านั้น ดังนั้น anon จึง "เขียน" อะไรไม่ได้เลย
--   - แอดมินต้องล็อกอินและผ่าน TOTP (aal2) ถึงจะผ่าน is_admin()
--   - ห้ามใส่ลิงก์ทำสำเนาเทมเพลตจริง เลขพร้อมเพย์ หรือข้อมูลลับในไฟล์นี้
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 0) schema private: ฟังก์ชันช่วยที่ไม่ต้องการให้เรียกผ่าน API
--    (Supabase เปิด API เฉพาะ schema public เป็นค่าเริ่มต้น schema นี้จึงไม่ถูกเปิดออกไป)
--    ต้องให้ USAGE กับ role ที่เขียนข้อมูล เพราะ CHECK/DEFAULT เรียกฟังก์ชันในนี้
-- -----------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;


-- อัปเดต updated_at อัตโนมัติทุกครั้งที่แก้แถว
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;


-- ตรวจว่า jsonb เป็น array ของข้อความ ไม่เกิน max_items ชิ้น แต่ละชิ้นยาว 1..max_len ตัวอักษร
create or replace function private.is_text_array(val jsonb, max_items integer, max_len integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when val is null or jsonb_typeof(val) <> 'array' then false
    else jsonb_array_length(val) <= max_items
      and not exists (
        select 1
        from jsonb_array_elements(val) as e(item)
        where jsonb_typeof(e.item) <> 'string'
           or char_length(e.item #>> '{}') not between 1 and max_len
      )
  end;
$$;


-- ตรวจ FAQ: array ของ {"q": "...", "a": "..."} (มีแค่ 2 คีย์นี้) ไม่เกิน 30 ข้อ
-- คำถามยาว 1..200 ตัวอักษร คำตอบยาว 1..1000 ตัวอักษร
create or replace function private.is_faq_array(val jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when val is null or jsonb_typeof(val) <> 'array' then false
    else jsonb_array_length(val) <= 30
      and not exists (
        select 1
        from jsonb_array_elements(val) as e(item)
        where case
          when jsonb_typeof(e.item) <> 'object' then true
          else not (e.item ? 'q' and e.item ? 'a')
            or exists (select 1 from jsonb_object_keys(e.item) as k(key) where k.key not in ('q', 'a'))
            or jsonb_typeof(e.item -> 'q') <> 'string'
            or jsonb_typeof(e.item -> 'a') <> 'string'
            or char_length(e.item ->> 'q') not between 1 and 200
            or char_length(e.item ->> 'a') not between 1 and 1000
        end
      )
  end;
$$;


-- -----------------------------------------------------------------------------
-- 1) products: สินค้าบนหน้าร้าน (อ่านได้ทุกคนยกเว้น draft)
--    ราคาเก็บเป็น "สตางค์" (จำนวนเต็ม) กันปัญหาทศนิยม 199 บาท = 19900
-- -----------------------------------------------------------------------------
create table public.products (
  id                uuid primary key default gen_random_uuid(),
  slug              text not null unique
                    check (char_length(slug) between 1 and 80 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name              text not null check (char_length(name) between 1 and 100),
  tagline           text check (char_length(tagline) <= 200),
  description       text check (char_length(description) <= 5000),
  price_satang      integer not null check (price_satang > 0 and price_satang <= 10000000),
  compare_at_satang integer check (compare_at_satang is null or compare_at_satang > price_satang),
  badge             text check (char_length(badge) <= 30),
  -- ที่อยู่รูปปก: https://... (เช่น bucket product-images) หรือ /images/... ในเว็บเอง
  cover_url         text check (char_length(cover_url) <= 500 and cover_url ~ '^(https://|/)'),
  screenshots       jsonb not null default '[]'::jsonb
                    check (private.is_text_array(screenshots, 12, 500)),
  youtube_id        text check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  features          jsonb not null default '[]'::jsonb
                    check (private.is_text_array(features, 30, 300)),
  includes          jsonb not null default '[]'::jsonb
                    check (private.is_text_array(includes, 30, 300)),
  requirements      jsonb not null default '[]'::jsonb
                    check (private.is_text_array(requirements, 20, 300)),
  faq               jsonb not null default '[]'::jsonb
                    check (private.is_faq_array(faq)),
  type              text not null default 'single' check (type in ('single', 'bundle')),
  -- รายการ slug ของสินค้าในชุด (ใช้เฉพาะ type = 'bundle' อย่างน้อย 2 ชิ้น)
  bundle_items      jsonb not null default '[]'::jsonb,
  status            text not null default 'draft'
                    check (status in ('draft', 'available', 'coming_soon')),
  sort_order        integer not null default 0 check (sort_order between -100000 and 100000),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint products_bundle_items_check check (
    case
      when not private.is_text_array(bundle_items, 10, 80) then false
      when type = 'bundle' then jsonb_array_length(bundle_items) >= 2
      else jsonb_array_length(bundle_items) = 0
    end
  )
);

comment on table public.products is 'สินค้าบนหน้าร้าน ราคาเป็นสตางค์ อ่านได้ทุกคนยกเว้น status = draft';

create index products_status_sort_idx on public.products (status, sort_order);


-- -----------------------------------------------------------------------------
-- 2) product_secrets: ลิงก์ทำสำเนาเทมเพลต (ห้ามหลุดถึงลูกค้าที่ยังไม่จ่าย)
--    แยกตารางจาก products เพื่อให้ products อ่านแบบสาธารณะได้โดยไม่เสี่ยง
-- -----------------------------------------------------------------------------
create table public.product_secrets (
  id         uuid primary key default gen_random_uuid(),
  product_id uuid not null unique references public.products (id) on delete cascade,
  copy_url   text not null
             check (char_length(copy_url) <= 500 and copy_url ~ '^https://docs\.google\.com/'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.product_secrets is 'ลิงก์ทำสำเนาเทมเพลต อ่าน/แก้ได้เฉพาะแอดมิน (aal2) และ service_role';


-- -----------------------------------------------------------------------------
-- 3) orders: ออร์เดอร์ (ลูกค้าไม่มีบัญชี ใช้ code + access token ดูสถานะ)
-- -----------------------------------------------------------------------------

-- สร้างรหัสออร์เดอร์สั้นอ่านง่าย เช่น MS-7K3Q9
-- ไม่ใช้ตัวที่สับสนง่าย (0 O 1 I L U) รหัสนี้ไม่ใช่ความลับ การเปิดดูออร์เดอร์ต้องใช้ access token
create or replace function private.new_order_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_code text;
begin
  for attempt in 1..20 loop
    v_code := 'MS-';
    for i in 1..5 loop
      v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::integer, 1);
    end loop;
    if not exists (select 1 from public.orders o where o.code = v_code) then
      return v_code;
    end if;
  end loop;
  raise exception 'new_order_code: could not generate a unique code';
end;
$$;

create table public.orders (
  id                    uuid primary key default gen_random_uuid(),
  code                  text not null unique
                        check (code ~ '^MS-[2-9A-HJKMNP-TV-Z]{5}$'),
  -- แฮช SHA-256 (hex) ของ access token ที่ให้ลูกค้าไว้เปิดดูออร์เดอร์ ไม่เก็บ token จริง
  access_token_hash     text not null check (access_token_hash ~ '^[0-9a-f]{64}$'),
  product_id            uuid not null references public.products (id) on delete restrict,
  product_name_snapshot text not null check (char_length(product_name_snapshot) between 1 and 100),
  -- ยอดที่ต้องโอน (สตางค์) คิดจากฐานข้อมูลฝั่งเซิร์ฟเวอร์ อาจบวกเศษสตางค์ให้ไม่ซ้ำกับออร์เดอร์อื่นที่ค้าง
  amount_satang         integer not null check (amount_satang > 0 and amount_satang <= 10000000),
  customer_name         text not null check (char_length(customer_name) between 1 and 100),
  customer_email        text not null
                        check (char_length(customer_email) <= 254 and customer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- path ของไฟล์สลิปใน bucket slips (ไม่ใช่ URL)
  slip_path             text check (char_length(slip_path) <= 300),
  slip_upload_count     integer not null default 0 check (slip_upload_count between 0 and 5),
  -- เวลาโอนตามที่ลูกค้ากรอก/ตามสลิป
  transfer_at           timestamptz,
  status                text not null default 'awaiting_payment'
                        check (status in ('awaiting_payment', 'slip_uploaded', 'verified',
                                          'delivered', 'rejected', 'cancelled')),
  -- เลขอ้างอิงธุรกรรมจากสลิป กันสลิปเดียวใช้กับ 2 ออร์เดอร์ (unique index ด้านล่าง)
  bank_ref              text check (char_length(bank_ref) between 1 and 100),
  verified_at           timestamptz,
  delivered_at          timestamptz,
  reject_reason         text check (char_length(reject_reason) <= 500),
  admin_note            text check (char_length(admin_note) <= 2000),
  -- แฮชของ IP (ใส่ salt ฝั่งเซิร์ฟเวอร์) ไม่เก็บ IP จริง
  ip_hash               text check (ip_hash ~ '^[0-9a-f]{64}$'),
  consent_privacy       boolean not null check (consent_privacy = true),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  -- สถานะต้องสอดคล้องกับเวลาที่บันทึก
  constraint orders_verified_has_time
    check (status not in ('verified', 'delivered') or verified_at is not null),
  constraint orders_delivered_has_time
    check (status <> 'delivered' or delivered_at is not null),
  constraint orders_rejected_has_reason
    check (status <> 'rejected' or reject_reason is not null)
);

alter table public.orders alter column code set default private.new_order_code();

comment on table public.orders is 'ออร์เดอร์ อ่าน/แก้ได้เฉพาะแอดมิน (aal2) ลูกค้าสร้างผ่านโค้ดฝั่งเซิร์ฟเวอร์ (service_role)';

-- สลิป 1 ใบ (เลขอ้างอิงธนาคาร) ใช้ได้กับออร์เดอร์เดียว
create unique index orders_bank_ref_key
  on public.orders (bank_ref)
  where bank_ref is not null;

-- ยอดโอน (ที่มีเศษสตางค์) ต้องไม่ซ้ำกันระหว่างออร์เดอร์ที่ยังค้างอยู่
-- ทำให้เจ้าของร้านจับคู่เงินเข้ากับออร์เดอร์ได้จากยอดเงินอย่างเดียว
create unique index orders_pending_amount_key
  on public.orders (amount_satang)
  where status in ('awaiting_payment', 'slip_uploaded');

create index orders_status_created_idx on public.orders (status, created_at desc);
create index orders_product_id_idx on public.orders (product_id);
create index orders_customer_email_idx on public.orders (customer_email);
create index orders_ip_hash_created_idx on public.orders (ip_hash, created_at desc) where ip_hash is not null;


-- -----------------------------------------------------------------------------
-- 4) quote_requests: ฟอร์มขอใบเสนอราคา (รับปรับไฟล์/ทำระบบอัตโนมัติ)
-- -----------------------------------------------------------------------------
create table public.quote_requests (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (char_length(name) between 1 and 100),
  email           text not null
                  check (char_length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  task            text not null check (char_length(task) between 1 and 2000),
  frequency       text check (char_length(frequency) <= 100),
  -- ใช้เวลากี่ชั่วโมงต่อครั้ง
  hours_each      numeric(6, 2) check (hours_each > 0 and hours_each <= 1000),
  tool            text not null check (tool in ('google_sheets', 'excel', 'other')),
  -- path ของไฟล์แนบใน bucket quote-files (ไม่ใช่ URL)
  file_path       text check (char_length(file_path) <= 300),
  deadline        date,
  budget          text check (char_length(budget) <= 100),
  status          text not null default 'new' check (status in ('new', 'replied', 'won', 'lost')),
  admin_note      text check (char_length(admin_note) <= 2000),
  consent_privacy boolean not null check (consent_privacy = true),
  ip_hash         text check (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.quote_requests is 'คำขอใบเสนอราคา อ่าน/แก้ได้เฉพาะแอดมิน (aal2)';

create index quote_requests_status_created_idx on public.quote_requests (status, created_at desc);
create index quote_requests_ip_hash_created_idx on public.quote_requests (ip_hash, created_at desc) where ip_hash is not null;


-- -----------------------------------------------------------------------------
-- 5) free_signups: คนที่ลงชื่อรับเทมเพลตฟรี
--    อีเมลต้องเป็นตัวพิมพ์เล็กเสมอ (เซิร์ฟเวอร์แปลงก่อนบันทึก) เพื่อให้ unique ไม่สนตัวพิมพ์
-- -----------------------------------------------------------------------------
create table public.free_signups (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (char_length(name) between 1 and 100),
  email             text not null unique
                    check (char_length(email) <= 254
                           and email = lower(email)
                           and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  consent_marketing boolean not null default false,
  unsubscribed_at   timestamptz,
  ip_hash           text check (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

comment on table public.free_signups is 'ผู้ลงชื่อรับของฟรี อ่าน/แก้ได้เฉพาะแอดมิน (aal2)';

create index free_signups_ip_hash_created_idx on public.free_signups (ip_hash, created_at desc) where ip_hash is not null;


-- -----------------------------------------------------------------------------
-- 6) admins: ผู้ใช้ Supabase Auth ที่เป็นแอดมิน
--    เพิ่มแอดมินคนแรกด้วย SQL Editor (ดู README) ไม่มีหน้าให้สมัคร
-- -----------------------------------------------------------------------------
create table public.admins (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null unique references auth.users (id) on delete cascade,
  email      text not null check (char_length(email) <= 254),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.admins is 'รายชื่อแอดมิน ต้องผ่าน TOTP (aal2) ด้วยถึงจะนับว่าเป็นแอดมิน';


-- -----------------------------------------------------------------------------
-- 7) audit_log: บันทึกการกระทำของแอดมิน (เพิ่มได้อย่างเดียว ห้ามแก้/ลบ)
--    ไม่มี updated_at เพราะแถวในตารางนี้แก้ไม่ได้
--    admin_id เก็บ auth.users.id ไว้ตรงๆ (ไม่ทำ foreign key) เพื่อให้ log อยู่ครบแม้ลบแอดมินไปแล้ว
-- -----------------------------------------------------------------------------
create table public.audit_log (
  id           uuid primary key default gen_random_uuid(),
  admin_id     uuid not null default auth.uid(),
  action       text not null check (char_length(action) between 1 and 100),
  target_table text check (char_length(target_table) <= 63),
  target_id    text check (char_length(target_id) <= 100),
  detail       jsonb not null default '{}'::jsonb
               check (jsonb_typeof(detail) = 'object' and octet_length(detail::text) <= 10000),
  created_at   timestamptz not null default now()
);

comment on table public.audit_log is 'บันทึกการกระทำของแอดมิน เพิ่มได้อย่างเดียว ห้าม update/delete';

create index audit_log_created_idx on public.audit_log (created_at desc);
create index audit_log_target_idx on public.audit_log (target_table, target_id);

-- กันการแก้/ลบทุกทาง (รวม service_role และ postgres) ไม่ใช่แค่ผ่าน RLS
create or replace function private.forbid_audit_log_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;

create trigger audit_log_no_update_delete
  before update or delete on public.audit_log
  for each row execute function private.forbid_audit_log_change();

create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function private.forbid_audit_log_change();


-- -----------------------------------------------------------------------------
-- 8) settings: ค่าตั้งค่าของร้าน (key/value)
--    is_public = true → เว็บอ่านได้โดยไม่ล็อกอิน; false → เฉพาะแอดมิน/เซิร์ฟเวอร์
-- -----------------------------------------------------------------------------
create table public.settings (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{0,49}$'),
  value       jsonb not null check (octet_length(value::text) <= 10000),
  is_public   boolean not null default false,
  description text check (char_length(description) <= 300),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  -- ชนิดข้อมูลของ key ที่รู้จัก
  constraint settings_known_value_types check (
    case key
      when 'shop_open'                 then jsonb_typeof(value) = 'boolean'
      when 'announcement'              then jsonb_typeof(value) = 'string' and char_length(value #>> '{}') <= 300
      when 'delivery_promise'          then jsonb_typeof(value) = 'string' and char_length(value #>> '{}') <= 100
      when 'order_expiry_hours'        then jsonb_typeof(value) = 'number' and (value #>> '{}')::numeric between 1 and 720
      when 'slip_retention_days'       then jsonb_typeof(value) = 'number' and (value #>> '{}')::numeric between 1 and 3650
      when 'quote_file_retention_days' then jsonb_typeof(value) = 'number' and (value #>> '{}')::numeric between 1 and 3650
      when 'free_template_url'         then jsonb_typeof(value) = 'string'
                                            and ((value #>> '{}') = '' or (value #>> '{}') ~ '^https://docs\.google\.com/')
      else true
    end
  ),
  -- ลิงก์ของฟรีต้องไม่เป็นสาธารณะ (ให้เฉพาะคนที่ลงชื่อ)
  constraint settings_free_template_url_private check (key <> 'free_template_url' or is_public = false)
);

comment on table public.settings is 'ค่าตั้งค่าร้าน อ่านได้ทุกคนเฉพาะ is_public = true แก้ได้เฉพาะแอดมิน (aal2)';


-- -----------------------------------------------------------------------------
-- 9) trigger updated_at
-- -----------------------------------------------------------------------------
create trigger products_set_updated_at        before update on public.products        for each row execute function private.set_updated_at();
create trigger product_secrets_set_updated_at before update on public.product_secrets for each row execute function private.set_updated_at();
create trigger orders_set_updated_at          before update on public.orders          for each row execute function private.set_updated_at();
create trigger quote_requests_set_updated_at  before update on public.quote_requests  for each row execute function private.set_updated_at();
create trigger free_signups_set_updated_at    before update on public.free_signups    for each row execute function private.set_updated_at();
create trigger admins_set_updated_at          before update on public.admins          for each row execute function private.set_updated_at();
create trigger settings_set_updated_at        before update on public.settings        for each row execute function private.set_updated_at();


-- -----------------------------------------------------------------------------
-- 10) public.is_admin(): เป็นแอดมินที่ผ่าน TOTP แล้วหรือไม่
--     security definer เพื่ออ่านตาราง admins ได้โดยไม่ติด RLS ของตารางนั้นเอง (กันวนซ้ำ)
--     anon ต้องเรียกได้ เพราะ RLS ของ products/settings/storage เรียกฟังก์ชันนี้ตอน anon อ่าน
--     ฟังก์ชันนี้บอกแค่ว่า "ผู้เรียกเอง" เป็นแอดมินไหม ไม่เปิดเผยข้อมูลอื่น
-- -----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and exists (
       select 1
       from public.admins a
       where a.user_id = auth.uid()
     );
$$;

comment on function public.is_admin() is 'true เมื่อผู้เรียกอยู่ในตาราง admins และล็อกอินผ่าน TOTP แล้ว (aal2)';

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 11) สิทธิ์ระดับตาราง (ชั้นป้องกันเพิ่มจาก RLS)
--     Supabase ให้สิทธิ์ทุกอย่างกับ anon/authenticated เป็นค่าเริ่มต้น จึงถอนออกก่อนแล้วให้เท่าที่ใช้
--     anon: อ่าน products และ settings ได้อย่างเดียว (RLS กรองต่ออีกชั้น)
--     authenticated: ได้สิทธิ์ตามที่แอดมินต้องใช้ แต่ RLS ยอมเฉพาะ is_admin()
-- -----------------------------------------------------------------------------
revoke all on table
  public.products, public.product_secrets, public.orders, public.quote_requests,
  public.free_signups, public.admins, public.audit_log, public.settings
from anon, authenticated;

grant select on table public.products, public.settings to anon, authenticated;
grant insert, update, delete on table public.products, public.settings to authenticated;
grant select, insert, update, delete on table
  public.product_secrets, public.orders, public.quote_requests, public.free_signups, public.admins
to authenticated;
grant select, insert on table public.audit_log to authenticated;

-- service_role ข้าม RLS ได้ จึงถอนสิทธิ์แก้/ลบ audit_log ออกตรงๆ (มี trigger กันอีกชั้น)
revoke update, delete, truncate on table public.audit_log from service_role;


-- -----------------------------------------------------------------------------
-- 12) RLS
--     เรียก is_admin()/auth.uid() ผ่าน (select ...) เพื่อให้ Postgres คำนวณครั้งเดียวต่อคำสั่ง
--     ไม่มี policy = ปฏิเสธ (เช่น update/delete ของ audit_log)
-- -----------------------------------------------------------------------------
alter table public.products        enable row level security;
alter table public.product_secrets enable row level security;
alter table public.orders          enable row level security;
alter table public.quote_requests  enable row level security;
alter table public.free_signups    enable row level security;
alter table public.admins          enable row level security;
alter table public.audit_log       enable row level security;
alter table public.settings        enable row level security;

-- products: ทุกคนเห็นสินค้าที่ไม่ใช่ draft / แอดมินเห็นทั้งหมดและแก้ได้
create policy products_select on public.products
  for select to anon, authenticated
  using (status <> 'draft' or (select public.is_admin()));
create policy products_insert_admin on public.products
  for insert to authenticated
  with check ((select public.is_admin()));
create policy products_update_admin on public.products
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
create policy products_delete_admin on public.products
  for delete to authenticated
  using ((select public.is_admin()));

-- settings: ทุกคนอ่านค่า public ได้ / แอดมินอ่านทั้งหมดและแก้ได้
create policy settings_select on public.settings
  for select to anon, authenticated
  using (is_public or (select public.is_admin()));
create policy settings_insert_admin on public.settings
  for insert to authenticated
  with check ((select public.is_admin()));
create policy settings_update_admin on public.settings
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
create policy settings_delete_admin on public.settings
  for delete to authenticated
  using ((select public.is_admin()));

-- product_secrets / orders / quote_requests / free_signups / admins: เฉพาะแอดมินทุกคำสั่ง
create policy product_secrets_admin_all on public.product_secrets
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy orders_admin_all on public.orders
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy quote_requests_admin_all on public.quote_requests
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy free_signups_admin_all on public.free_signups
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy admins_admin_all on public.admins
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- audit_log: แอดมินอ่านและเพิ่มได้ (เพิ่มได้เฉพาะในชื่อตัวเอง) / ไม่มีใคร update/delete
create policy audit_log_select_admin on public.audit_log
  for select to authenticated
  using ((select public.is_admin()));
create policy audit_log_insert_admin on public.audit_log
  for insert to authenticated
  with check ((select public.is_admin()) and admin_id = (select auth.uid()));


-- -----------------------------------------------------------------------------
-- 13) ค่าเริ่มต้นของ settings
--     ใส่ใน migration (ไม่ใช่ seed) เพราะโค้ดต้องพึ่งค่าเหล่านี้ทุกสภาพแวดล้อม
--     on conflict do nothing: ถ้าเจ้าของร้านแก้ค่าแล้ว จะไม่ถูกเขียนทับ
-- -----------------------------------------------------------------------------
insert into public.settings (key, value, is_public, description) values
  ('shop_open',                 'true'::jsonb,           true,  'เปิดรับออร์เดอร์อยู่หรือไม่'),
  ('announcement',              '""'::jsonb,             true,  'ข้อความประกาศบนเว็บ ว่าง = ไม่แสดง'),
  ('delivery_promise',          '"24 ชั่วโมง"'::jsonb,   true,  'TODO เจ้าของร้านยืนยัน: ระยะเวลาส่งลิงก์หลังยืนยันการโอน'),
  ('order_expiry_hours',        '24'::jsonb,             false, 'ออร์เดอร์ที่ยังไม่โอนจะหมดอายุหลังกี่ชั่วโมง'),
  ('slip_retention_days',       '90'::jsonb,             false, 'TODO เจ้าของร้านยืนยัน: เก็บไฟล์สลิปกี่วันก่อนลบ'),
  ('quote_file_retention_days', '180'::jsonb,            false, 'TODO เจ้าของร้านยืนยัน: เก็บไฟล์แนบใบเสนอราคากี่วันก่อนลบ'),
  ('free_template_url',         '""'::jsonb,             false, 'ลิงก์ทำสำเนาเทมเพลตฟรี ใส่ผ่านหลังบ้านเท่านั้น (ห้ามใส่ในโค้ด)')
on conflict (key) do nothing;
