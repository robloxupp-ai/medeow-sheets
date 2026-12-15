import type { APIRoute } from 'astro';
import { ADMIN_SESSION_MAX_AGE_SECONDS } from '../../../lib/admin/access';

/**
 * GET /api/admin/session  ข้อมูล session ของแอดมินที่ล็อกอินอยู่ (อีเมล, เวลาที่ต้องล็อกอินใหม่)
 * middleware ตรวจแล้วว่าเป็นแอดมินเต็มขั้น ไม่ผ่าน = 401 ก่อนถึงไฟล์นี้
 * หน้าหลังบ้านในงานถัดไปใช้เช็กว่ายังล็อกอินอยู่ไหม
 */
export const prerender = false;

export const GET: APIRoute = ({ locals }) => {
  const admin = locals.admin;
  if (!admin || admin.stage !== 'full') {
    return new Response(JSON.stringify({ ok: false }), {
      status: 401,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  return new Response(
    JSON.stringify({
      ok: true,
      email: admin.user.email,
      expiresAt: new Date((admin.loginAt + ADMIN_SESSION_MAX_AGE_SECONDS) * 1000).toISOString(),
    }),
    { headers: { 'Content-Type': 'application/json; charset=utf-8' } },
  );
};
