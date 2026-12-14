# Medeow Sheets

เว็บร้านขายเทมเพลต Google Sheets แบบใช้ได้ทันที สร้างด้วย [Astro](https://astro.build) + [Tailwind CSS](https://tailwindcss.com)

## สิ่งที่ต้องมีในเครื่อง

- [Node.js](https://nodejs.org) เวอร์ชัน 22 ขึ้นไป (เช็กได้ด้วยคำสั่ง `node -v`)
- [Git](https://git-scm.com)

## วิธีรันบนเครื่องตัวเอง

1. เปิด Terminal ในโฟลเดอร์โปรเจกต์นี้
2. ติดตั้งแพ็กเกจ (ทำครั้งแรกครั้งเดียว หรือเมื่อมีแพ็กเกจใหม่)
   ```
   npm install
   ```
3. คัดลอก `.env.example` เป็น `.env` แล้วใส่ค่าจริง อย่างน้อย 3 ค่าของ Supabase (ดูหัวข้อ "ค่าลับและการตั้งค่า" ด้านล่าง)
4. เปิดเว็บแบบทดสอบ
   ```
   npm run dev
   ```
   แล้วเปิดเบราว์เซอร์ไปที่ http://localhost:4321
5. กด `Ctrl + C` ใน Terminal เพื่อปิด

## คำสั่งที่ใช้บ่อย

| คำสั่ง | ทำอะไร |
| --- | --- |
| `npm run dev` | เปิดเว็บทดสอบบนเครื่อง แก้ไฟล์แล้วหน้าเว็บอัปเดตเอง |
| `npm run build` | สร้างเว็บฉบับจริงไว้ในโฟลเดอร์ `dist/` (ต้องผ่านทุกครั้งก่อนขึ้นเว็บ) |
| `npm run preview` | เปิดดูเว็บฉบับที่ build แล้ว (จำลอง Cloudflare Workers บนเครื่อง ต้อง `npm run build` ก่อน) |
| `npm run test:rls` | ทดสอบว่าคนทั่วไปอ่าน/แก้ข้อมูลลับใน Supabase ไม่ได้ (ดูหัวข้อ "ฐานข้อมูล Supabase") |

## โครงสร้างโฟลเดอร์

```
src/pages/       หน้าเว็บ (ไฟล์ 1 ไฟล์ = 1 หน้า)
src/components/  ชิ้นส่วนที่ใช้ซ้ำ เช่น ปุ่ม การ์ดสินค้า
src/layouts/     โครงหน้าเว็บหลัก (BaseLayout.astro)
src/lib/         โค้ดช่วยเหลือ เช่น เชื่อมฐานข้อมูล (src/lib/supabase/, src/lib/products.ts)
src/config/      ค่าตั้งค่าของร้าน
src/styles/      ไฟล์ CSS (Tailwind)
public/images/   รูปภาพ
docs/            เอกสารประกอบ
src/middleware.ts            ใส่ security headers ให้หน้าที่ทำงานฝั่งเซิร์ฟเวอร์
src/lib/security-headers.ts  กฎ security headers ทั้งหมด (แก้ที่นี่ที่เดียว)
integrations/                โค้ดเสริมตอน build (เขียนไฟล์ _headers, ตรวจคีย์ลับไม่หลุดไปฝั่งเบราว์เซอร์)
cloudflare.config.ts         ตั้งค่า Worker บน Cloudflare (ชื่อ, compatibility date, binding)
supabase/migrations/         โครงสร้างฐานข้อมูล (ตาราง, RLS, Storage) แก้ฐานข้อมูลผ่านไฟล์ที่นี่เท่านั้น
supabase/seed.sql            สินค้าเริ่มต้น
scripts/test-rls.ts          สคริปต์ทดสอบสิทธิ์ (npm run test:rls)
```

ผลการ build อยู่ใน `.cloudflare/output/` (ไม่ขึ้น git)

## เรื่องความปลอดภัย

- **ห้าม** commit ไฟล์ `.env` หรือใส่คีย์ลับ เลขพร้อมเพย์ เลขบัญชี ลงในโค้ด
- กติกาทั้งหมดอยู่ใน [CLAUDE.md](CLAUDE.md) วิธีแจ้งช่องโหว่อยู่ใน [SECURITY.md](SECURITY.md)

## หน้าไฟล์นิ่ง กับ หน้าฝั่งเซิร์ฟเวอร์

- ทุกหน้าเป็น **ไฟล์นิ่ง** (prerender ตอน build) เป็นค่าเริ่มต้น เร็ว ปลอดภัย และไม่กินโควตาฟรีของ Cloudflare
- หน้าที่ต้องใช้ข้อมูลสด (หน้าสินค้า, `/api/*`, `/checkout/*`, `/order-status`, `/admin/*`)
  ให้ใส่บรรทัดนี้ในไฟล์หน้านั้นเอง:
  ```ts
  export const prerender = false;
  ```
- Security headers (CSP, HSTS ฯลฯ) ตั้งไว้ที่ `src/lib/security-headers.ts` ที่เดียว
  ระบบจะใส่ให้ทั้งหน้าไฟล์นิ่ง (ผ่านไฟล์ `_headers` ที่สร้างตอน build) และหน้าฝั่งเซิร์ฟเวอร์ (ผ่าน `src/middleware.ts`)
  **อย่าสร้างไฟล์ `public/_headers` เอง** (build จะหยุดพร้อมแจ้งเตือน)

## ค่าลับและการตั้งค่า

ค่าทั้งหมดมีชื่ออยู่ใน `.env.example` แบ่งเป็น 2 แบบ:

- **สาธารณะ** (ขึ้นต้น `PUBLIC_`): ถูกฝังลงในเว็บตอน build ใครเปิดเว็บก็เห็นได้ ไม่เป็นไร
- **ลับ** (ไม่มี `PUBLIC_`): อ่านตอน Worker ทำงาน ใช้เฉพาะโค้ดฝั่งเซิร์ฟเวอร์ ห้ามหลุดถึงเบราว์เซอร์เด็ดขาด

| ชื่อ | แบบ | ใช้ทำอะไร | หาค่าได้ที่ | ใส่บน Cloudflare ที่ |
| --- | --- | --- | --- | --- |
| `PUBLIC_SUPABASE_URL` | สาธารณะ | ที่อยู่ Supabase | Supabase → Project Settings → API | Build variables |
| `PUBLIC_SUPABASE_ANON_KEY` | สาธารณะ | อ่านสินค้า/ค่าตั้งค่าสาธารณะ (RLS คุมสิทธิ์) | Supabase → Project Settings → API Keys → **anon / publishable** | Build variables |
| `SUPABASE_SERVICE_ROLE_KEY` | **ลับ** | ข้าม RLS ได้ทั้งหมด ใช้สร้างออร์เดอร์ ฯลฯ | Supabase → Project Settings → API Keys → **service_role / secret** | **Secret** ของ Worker |
| `PUBLIC_CONTACT_EMAIL` | สาธารณะ | อีเมลร้านท้ายเว็บ | อีเมลของร้าน | Build variables |
| `PUBLIC_TURNSTILE_SITE_KEY` | สาธารณะ | กันบอทในฟอร์ม (งานถัดไป) | Cloudflare → Turnstile | Build variables |
| `TURNSTILE_SECRET_KEY`, `PROMPTPAY_ID`, `IP_HASH_SALT`, `UNSUBSCRIBE_SECRET`, `ALERT_WEBHOOK_URL` | **ลับ** | ใช้ในงานถัดไป | ดูคำอธิบายใน `.env.example` | **Secret** ของ Worker |

> **ระวัง:** ห้ามวาง service_role key ลงในช่อง `PUBLIC_SUPABASE_ANON_KEY` เด็ดขาด
> (ถ้าวางผิด `npm run build` จะหยุดและเตือน ให้เข้า Supabase เปลี่ยนคีย์ใหม่ทันที)

**ในเครื่อง:** คัดลอก `.env.example` เป็น `.env` แล้วใส่ค่า ใช้ไฟล์ `.env` ไฟล์เดียว (ไม่ต้องสร้าง `.dev.vars`)
ไฟล์ `.env` อยู่ใน `.gitignore` แล้ว จะไม่ถูก commit

**บน Cloudflare** (หลังสร้าง Worker แล้ว ดูหัวข้อถัดไป):

- ค่าลับ: Dashboard → **Workers & Pages** → เลือก `medeow-sheets` → **Settings** → **Variables and Secrets** → **Add**
  → เลือก Type เป็น **Secret** → ใส่ชื่อและค่า → **Deploy**
- ค่าสาธารณะ `PUBLIC_*`: หน้าเดียวกัน → **Settings** → **Build** → **Variables and secrets** → **Add**
  แล้วสั่ง build ใหม่ (push โค้ดหรือกด Retry build) เพราะค่าพวกนี้ถูกฝังตอน build
- **ห้าม** ใส่ `SUPABASE_SERVICE_ROLE_KEY` ใน Build variables (ใส่เป็น Secret ของ Worker เท่านั้น)
- โค้ดฝั่งเซิร์ฟเวอร์อ่านค่าลับด้วย `import { env } from 'cloudflare:workers'` แล้วใช้ `env.ชื่อตัวแปร`
  (ใช้ในไฟล์ `*.server.ts` เท่านั้น) เมื่อเริ่มใช้ค่าลับตัวไหน ให้ประกาศชื่อใน `cloudflare.config.ts`
  ด้วย `bindings.secret()` แล้วรัน `npm run generate-types`

ห้ามวางค่าลับในแชต ใน issue หรือในโค้ดเด็ดขาด

### การเชื่อม Supabase ในโค้ด

| ไฟล์ | ใช้คีย์ | ใช้ทำอะไร |
| --- | --- | --- |
| `src/lib/supabase/public.ts` | anon | อ่านสินค้าและค่าตั้งค่าสาธารณะ |
| `src/lib/supabase/admin-session.ts` | anon + cookie ของแอดมิน | หลังบ้าน (งานที่ 12) สิทธิ์ตาม RLS |
| `src/lib/supabase/service.server.ts` | **service_role** | งานฝั่งเซิร์ฟเวอร์ที่ต้องข้าม RLS **ห้าม import ในโค้ดฝั่งเบราว์เซอร์** |
| `src/lib/products.ts` | (ผ่าน public.ts) | `getProducts()`, `getProductBySlug()`, `getBundleSummary()`, `getPublicSettings()` |

ตัวกันคีย์หลุด (`integrations/server-only-guard.ts`) ทำงานทุกครั้งที่ `npm run build`:

1. ถ้า `PUBLIC_SUPABASE_ANON_KEY` เป็นคีย์ลับ → build หยุด
2. ถ้าโค้ดฝั่งเบราว์เซอร์ import ไฟล์ `*.server.ts` หรือ `cloudflare:workers` → build หยุด
3. หลัง build ค้นทุกไฟล์ที่ส่งให้เบราว์เซอร์ ถ้าเจอคำว่า `service_role` หรือค่าคีย์จริง → build หยุด
   (ดูผลได้จากบรรทัด `[medeow:server-only-guard]` ตอน build)

**แคช:** หน้าที่แสดงสินค้าส่ง `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=300`
และเก็บผลจากฐานข้อมูลในหน่วยความจำของ Worker 60 วินาที ราคาที่แก้ในหลังบ้านจึงขึ้นบนเว็บภายในประมาณ 1 นาที

**ถ้าเรียก Supabase ไม่สำเร็จ:** ลูกค้าเห็นหน้า "ร้านปิดปรับปรุงชั่วคราว" (สถานะ 503) โดยไม่มีรายละเอียด error
รายละเอียดอยู่ใน log ของ Worker: Dashboard → Workers & Pages → `medeow-sheets` → **Logs** (ค้นคำว่า `[shop-data]`)

## การขึ้นเว็บจริง (Cloudflare Workers)

เว็บนี้ฝากบน Cloudflare Workers แผนฟรี ใช้ตัวเชื่อม `@astrojs/cloudflare` รุ่น 15
ซึ่งใช้เครื่องมือ `cf` ของ Cloudflare (รุ่นใหม่แทน `wrangler`) และตั้งค่าในไฟล์ `cloudflare.config.ts`

### ครั้งแรก: เชื่อม GitHub ให้ขึ้นเว็บอัตโนมัติ

1. สมัครบัญชีที่ https://dash.cloudflare.com/sign-up (แผน Free) แล้วยืนยันอีเมล
   และเปิดล็อกอิน 2 ชั้น (My Profile → Authentication) ทันที
2. ไปที่ **Workers & Pages** (ถ้าถามให้ตั้งชื่อ subdomain ของบัญชี ให้ตั้ง ชื่อนี้จะอยู่ในที่อยู่เว็บ
   เช่น `https://medeow-sheets.<ชื่อนี้>.workers.dev`)
3. กด **Create application** → **Import a repository** → เชื่อมบัญชี GitHub
   ตอน GitHub ถามสิทธิ์ ให้เลือก **Only select repositories** แล้วเลือกแค่ `medeow-sheets`
4. เลือก repo `medeow-sheets` แล้วตั้งค่า:
   - Project name: `medeow-sheets` (ต้องตรงกับ `name` ใน `cloudflare.config.ts`
     ถ้าอยากใช้ชื่ออื่น ให้แก้ชื่อในไฟล์นั้นให้ตรงกันด้วย)
   - Build command: `npx cf build`
   - Deploy command: `npx cf deploy --prebuilt`
   - Root directory: `/` (ค่าเดิม)
5. กด **Save and Deploy** รอจน build เสร็จ แล้วเปิดที่อยู่ `https://medeow-sheets.<subdomain>.workers.dev`

หลังจากนี้ **ทุกครั้งที่ push ขึ้น branch `main` เว็บจะอัปเดตเอง** ดูผลได้ที่แท็บ **Deployments**

### ตรวจหลังขึ้นเว็บ

เปิด PowerShell แล้วรัน (ใช้ `curl.exe` ไม่ใช่ `curl` เพราะใน PowerShell `curl` เป็นคำสั่งอื่น):

```powershell
curl.exe -I https://medeow-sheets.<subdomain>.workers.dev/
curl.exe https://medeow-sheets.<subdomain>.workers.dev/api/health
```

- คำสั่งแรกต้องเห็น `content-security-policy` (มี `frame-ancestors 'none'`), `strict-transport-security`,
  `x-content-type-options`, `referrer-policy`, `permissions-policy`
- คำสั่งที่สองต้องได้ `{"ok":true}`
- เปิดเว็บใน Chrome กด `F12` → แท็บ **Console** ต้องไม่มีข้อความสีแดงเรื่อง Content Security Policy

### ขึ้นเว็บจากเครื่องตัวเอง (ไม่บังคับ ใช้ตอนฉุกเฉิน)

```powershell
npx cf auth login
npx cf deploy
```

คำสั่งแรกเปิดเบราว์เซอร์ให้ล็อกอิน Cloudflare (ทำครั้งเดียว) คำสั่งที่สอง build แล้วอัปโหลดขึ้น Worker
ถ้าอยากลองก่อนโดยไม่อัปโหลด ใช้ `npx cf deploy --dry-run`

## ฐานข้อมูล Supabase

โครงสร้างฐานข้อมูลทั้งหมดอยู่ในไฟล์ `supabase/migrations/*.sql` **ห้ามสร้างหรือแก้ตารางในหน้าเว็บ Supabase**
ถ้าต้องเปลี่ยนโครงสร้าง ให้เพิ่มไฟล์ migration ใหม่ แล้วสั่ง `db push`

| ตาราง | ใครอ่านได้ | ใครแก้ได้ |
| --- | --- | --- |
| `products` | ทุกคน (ยกเว้น `draft`) | แอดมิน |
| `settings` | ทุกคน เฉพาะค่า `is_public` | แอดมิน |
| `product_secrets`, `orders`, `quote_requests`, `free_signups`, `admins` | แอดมิน | แอดมิน |
| `audit_log` | แอดมิน | เพิ่มได้อย่างเดียว ห้ามแก้/ลบ (แม้แต่ service_role) |

"แอดมิน" = อยู่ในตาราง `admins` **และ** ล็อกอินผ่าน TOTP แล้ว (aal2) ลูกค้าไม่มีบัญชี
ข้อมูลจากลูกค้า (ออร์เดอร์ ฟอร์ม ไฟล์) ถูกบันทึกโดยโค้ดฝั่งเซิร์ฟเวอร์หลังตรวจแล้วเท่านั้น

Storage: `slips` และ `quote-files` เป็นแบบส่วนตัว (แอดมินเปิดดูผ่าน signed URL อายุสั้น)
`product-images` เปิดดูได้ทุกคน แต่อัปโหลด/ลบได้เฉพาะแอดมิน

### ครั้งแรก: สร้างฐานข้อมูลจากไฟล์ migration

ทำใน PowerShell ที่โฟลเดอร์โปรเจกต์

1. สร้างโปรเจกต์ที่ https://supabase.com/dashboard (ถ้ายังไม่มี) เลือก Region **Southeast Asia (Singapore)**
   ตั้ง Database password ยาวๆ แล้วเก็บในตัวจัดการรหัสผ่าน (ใช้ตอน `link`)
2. ติดตั้ง Supabase CLI ไว้ในโปรเจกต์ แล้วเช็กว่าใช้ได้
   ```powershell
   npm install supabase --save-dev
   npx supabase --version
   ```
3. ล็อกอิน (เปิดเบราว์เซอร์ให้กดยืนยัน ทำครั้งเดียว)
   ```powershell
   npx supabase login
   ```
4. เชื่อมโฟลเดอร์นี้กับโปรเจกต์ (Project ref ดูได้จาก Project Settings → General) ระบบจะถาม Database password
   ```powershell
   npx supabase link --project-ref <project-ref>
   ```
5. ดูก่อนว่าจะสร้างอะไรบ้าง (ยังไม่เปลี่ยนอะไร) แล้วค่อยสั่งจริงพร้อมใส่สินค้าเริ่มต้น
   ```powershell
   npx supabase db push --remote --dry-run
   npx supabase db push --remote --include-seed
   ```
   (CLI รุ่น 3 ขึ้นไปต้องใส่ `--remote` ไม่อย่างนั้นจะพยายามส่งเข้าฐานข้อมูลบนเครื่อง)
6. ปิดการสมัครสมาชิก: Dashboard → **Authentication** → **Sign In / Providers** → ปิด **Allow new users to sign up** → Save
7. ใส่ค่าใน `.env`: `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   (Project Settings → API Keys) แล้วรัน
   ```powershell
   npm run test:rls
   ```
   ต้องได้ "ผ่านทั้งหมด" ถ้ามีข้อ "ไม่ผ่าน" ห้ามเปิดเว็บจริง
8. Dashboard → **Advisors** → **Security Advisor** กด Refresh ต้องไม่มีรายการระดับ **Error**

### เพิ่มแอดมินคนแรก (ทำตอนทำหลังบ้าน)

1. Dashboard → **Authentication** → **Users** → **Add user** → **Create new user** ใส่อีเมลร้านและรหัสผ่านยาวๆ
2. Dashboard → **SQL Editor** วางคำสั่งนี้ (เปลี่ยนอีเมล) แล้วกด Run
   ```sql
   insert into public.admins (user_id, email)
   select id, email from auth.users where email = 'อีเมลแอดมิน';
   ```
   (นี่คือการเพิ่มข้อมูล ไม่ใช่เปลี่ยนโครงสร้าง จึงทำใน SQL Editor ได้)
