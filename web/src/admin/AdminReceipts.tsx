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

const SOURCE_LABEL = { upload: 'PDF', telegram: 'PDF из бота', manual: 'вручную' } as const;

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

  async function upload(file: File) {
    setNotice(null);
    if (file.size > 10 * 1024 * 1024) {
      setNotice('Файл больше 10 МБ.');
      return;
    }
    setBusy('upload');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { result } = await api<{ result: UploadResult }>('/api/admin/receipts/upload', { form: fd, method: 'POST' });
      if (result.duplicate && result.status === 'applied') {
        setNotice(`Эта накладная уже проведена (поступление №${result.id}). Повторно остатки не добавляются.`);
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
        <p className="muted small">
          Загрузите PDF-накладную поставщика (УПД, ТОРГ-12, счёт-фактура) — позиции распознаются автоматически. Остатки изменятся только после того, как вы
          проверите черновик и нажмёте «Провести». Ещё проще — переслать PDF боту магазина в личные сообщения.
        </p>
        <label className={`btn btn-primary btn-block file-btn ${busy ? 'is-disabled' : ''}`}>
          {busy === 'upload' ? 'Распознаём накладную…' : '📄 Загрузить PDF-накладную'}
          <input
            type="file"
            accept="application/pdf,.pdf"
            hidden
            disabled={busy !== null}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload(f);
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
