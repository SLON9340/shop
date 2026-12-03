import { api } from '../api';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Загружает обложку на сервер, возвращает её адрес (/uploads/…). */
export async function uploadImage(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error('Файл больше 5 МБ');
  const fd = new FormData();
  fd.append('file', file);
  const r = await api<{ url: string }>('/api/admin/uploads', { form: fd, method: 'POST' });
  return r.url;
}
