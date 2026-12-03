import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Empty, ErrorBox, Loading } from '../components/States';
import { formatDate, formatRub, plural } from '../format';
import type { Receipt, ReceiptListItem } from '../types';

interface UploadResult {
  id: number;
  duplicate: boolean;
  status: 'draft' | 'applied';
}

const SOURCE_LABEL = { upload: 'из админки', telegram: 'из Telegram', manual: 'вручную' } as const;

/** Список поступлений от поставщиков и загрузка новой накладной. */
export function AdminReceipts() {
  const navigate = useNavigate();
  const [list, setList] = useState<ReceiptListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'upload' | 'manual' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<{ receipts: ReceiptListItem[] }>('/api/admin/receipts')
      .then((r) => setList(r.receipts))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const [mode, setMode] = useState<'invoice' | 'cover' | 'stack'>('invoice');

  async function upload(files: File[]) {
    setNotice(null);
    if (files.some(file => file.size > 10 * 1024 * 1024)) {
      setNotice('Файл больше 10 МБ.');
      return;
    }
    if (files.length > 10 || files.reduce((total, f) => total + f.size, 0) > 30 * 1024 * 1024) {
      setNotice('Выберите до 10 фотографий общим размером до 30 МБ.');
      return;
    }
    setBusy('upload');
    try {
      const fd = new FormData();
      for (const file of files) fd.append('file', file);
      const { result } = await api<{ result: UploadResult }>(`/api/admin/receipts/upload?mode=${mode}`, { form: fd, method: 'POST' });
      if (result.duplicate && result.status === 'applied') {
        setNotice(`Этот комплект уже проведён (поступление №${result.id}). Повторно остатки не добавляются.`);
        load();
        return;
      }
      navigate(`/admin/receipts/${result.id}`);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function manual() {
    setBusy('manual');
    try {
      const { receipt } = await api<{ receipt: Receipt }>('/api/admin/receipts', { method: 'POST' });
      navigate(`/admin/receipts/${receipt.id}`);
    } catch (e) {
      setNotice((e as Error).message);
      setBusy(null);
    }
  }

  return (
    <>
      <div className="card stack">
        <h1 className="page-title">Поступление товара</h1>
        <label>Что загружаем
          <select className="input" disabled={busy !== null} value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
            <option value="invoice">Накладная</option>
            <option value="cover">Обложки дисков</option>
            <option value="stack">Стопка дисков</option>
          </select>
        </label>
        <p className="muted small">{mode === 'invoice' ? <>
          Выберите один PDF или фотографии страниц одной накладной в порядке чтения (JPEG, PNG).
          Их также можно отправить боту в личные сообщения. Проверьте черновик и нажмите «Провести», чтобы обновить остатки.
        </> : mode === 'cover'
          ? 'Снимите каждую обложку крупно, по одной игре на фото. Для Telegram добавьте к фото подпись «диск».'
          : 'Снимите только корешки, по одному в каждой горизонтальной строке. Для Telegram подпишите фото «стопка». Почерк логотипов и мелкие надписи могут потребовать правки.'}</p>
        <label className={`btn btn-primary btn-block file-btn ${busy ? 'is-disabled' : ''}`}>
          {busy === 'upload' ? 'Распознаём…' : mode === 'invoice' ? 'Загрузить PDF или фотографии' : 'Загрузить фото дисков'}
          <input
            type="file"
            accept={mode === 'invoice' ? 'application/pdf,.pdf,image/jpeg,image/png' : 'image/jpeg,image/png'}
            multiple
            hidden
            disabled={busy !== null}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) void upload(files);
            }}
          />
        </label>
        <button type="button" className="btn btn-secondary btn-block" disabled={busy !== null} onClick={manual}>
          {busy === 'manual' ? 'Создаём…' : 'Ввести позиции вручную'}
        </button>
        {notice && <div className="notice notice-warning">{notice}</div>}
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !list ? (
        <Loading />
      ) : list.length === 0 ? (
        <Empty icon="📦" title="Поступлений пока нет" />
      ) : (
        <div className="card list">
          {list.map((r) => (
            <Link key={r.id} to={`/admin/receipts/${r.id}`} className="order-row">
              <div className="order-head">
                <b>№{r.id}</b>
                <span className={`badge ${r.status === 'draft' ? 'badge-warning' : 'badge-success'}`}>{r.status === 'draft' ? 'Черновик' : 'Проведено'}</span>
              </div>
              <div className="small">
                {r.supplierName || 'Поставщик не указан'}
                {r.documentNumber ? ` · накладная ${r.documentNumber}` : ''}
                {r.documentDate ? ` от ${r.documentDate}` : ''}
              </div>
              <div className="muted small">
                {r.itemsCount} {plural(r.itemsCount, 'позиция', 'позиции', 'позиций')} · {r.units} шт. · закупка {formatRub(r.totalCostKopecks)} ·{' '}
                {SOURCE_LABEL[r.source]} · {formatDate(r.appliedAt ?? r.createdAt)}
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
