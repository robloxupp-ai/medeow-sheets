/**
 * ============================================================================
 *  !!! ห้าม IMPORT ไฟล์นี้ในโค้ดฝั่งเบราว์เซอร์ !!!  (ใช้ service_role ผ่าน service.server.ts)
 * ============================================================================
 *
 * QuoteRepository ตัวจริง: เขียนตาราง quote_requests และ bucket quote-files (ส่วนตัว)
 * ด้วย Supabase client สิทธิ์ service_role (ลูกค้าไม่ได้ล็อกอิน RLS จึงไม่ให้ anon เขียนอะไรเลย)
 *
 * - ใช้ query builder ของ Supabase เท่านั้น ไม่ต่อสตริง SQL เอง (กติกาข้อ 6)
 * - ระบุค่าที่บันทึกทีละช่อง status/admin_note ใช้ค่าเริ่มต้นของฐานข้อมูลเสมอ
 * - error จากฐานข้อมูลโยนต่อเป็นข้อความภายใน (ผู้เรียกต้องจับแล้วตอบลูกค้าด้วยข้อความกลางๆ กติกาข้อ 10)
 */
import { getServiceSupabase } from '../supabase/service.server';
import type { NewQuote, QuoteRepository } from './service';

const QUOTE_BUCKET = 'quote-files';

class QuoteStoreError extends Error {
  constructor(where: string, error: unknown) {
    const e = (error ?? {}) as { code?: unknown; message?: unknown };
    super(`quotes ${where}: ${[e.code, e.message].filter((part) => typeof part === 'string').join(' ')}`);
    this.name = 'QuoteStoreError';
  }
}

export function createSupabaseQuoteRepository(): QuoteRepository {
  const db = getServiceSupabase();

  return {
    async countSinceByIp(ipHash, since) {
      const { count, error } = await db
        .from('quote_requests')
        .select('id', { count: 'exact', head: true })
        .eq('ip_hash', ipHash)
        .gte('created_at', since.toISOString());
      if (error) throw new QuoteStoreError('count by ip', error);
      return count ?? 0;
    },

    async uploadFile(path, file, contentType) {
      const { error } = await db.storage
        .from(QUOTE_BUCKET)
        .upload(path, file, { contentType, upsert: false, cacheControl: 'private, max-age=0' });
      if (error) throw new QuoteStoreError('upload file', error);
    },

    async removeFile(path) {
      const { error } = await db.storage.from(QUOTE_BUCKET).remove([path]);
      if (error) throw new QuoteStoreError('remove file', error);
    },

    async insertQuote(quote: NewQuote) {
      const { error } = await db.from('quote_requests').insert({
        name: quote.name,
        email: quote.email,
        task: quote.task,
        frequency: quote.frequency,
        hours_each: quote.hoursEach,
        tool: quote.tool,
        file_path: quote.filePath,
        deadline: quote.deadline,
        budget: quote.budget,
        consent_privacy: true,
        ip_hash: quote.ipHash,
      });
      if (error) throw new QuoteStoreError('insert', error);
    },
  };
}
