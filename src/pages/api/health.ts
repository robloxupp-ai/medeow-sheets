import type { APIRoute } from 'astro';

// ทำงานฝั่งเซิร์ฟเวอร์ทุกครั้ง (ไม่ใช่ไฟล์นิ่ง) เพื่อให้ตัวตรวจเว็บล่มรู้ว่า Worker ยังทำงาน
// TODO (งานที่ 19): เพิ่มการเช็กว่าเชื่อมฐานข้อมูล Supabase ได้
export const prerender = false;

export const GET: APIRoute = () =>
  Response.json(
    { ok: true },
    { headers: { 'Cache-Control': 'no-store' } },
  );
