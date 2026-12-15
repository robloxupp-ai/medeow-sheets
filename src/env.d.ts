/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /**
     * ใส่โดย src/middleware.ts เมื่อเป็นแอดมินเต็มขั้น (aal2 + is_admin()) หรือกำลังอยู่หน้ารหัส 6 หลัก
     * supabase = client ที่ใช้ session ของแอดมินเอง (RLS ทำงาน) ห้ามใช้ service_role แทนโดยไม่จำเป็น
     */
    admin?: {
      user: import('./lib/admin/access').AdminUser;
      /** วินาที (Unix) ที่ล็อกอินด้วยรหัสผ่าน */
      loginAt: number;
      /** 'full' = ผ่าน aal2 แล้ว, 'mfa' = ผ่านรหัสผ่านแล้ว รอรหัส 6 หลัก (เฉพาะหน้า /admin/mfa/*) */
      stage: 'full' | 'mfa';
      supabase: import('@supabase/supabase-js').SupabaseClient;
    };
  }
}
