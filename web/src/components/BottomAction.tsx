import { useEffect, useRef } from 'react';
import { inTelegram, tg } from '../telegram';

interface Props {
  text: string;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
}

/**
 * Главная кнопка экрана. В Telegram управляет нативной MainButton,
 * в обычном браузере рисует закреплённую кнопку внизу страницы.
 */
export function BottomAction({ text, onClick, disabled = false, loading = false }: Props) {
  const handler = useRef(onClick);
  handler.current = onClick;

  useEffect(() => {
    if (!inTelegram || !tg) return;
    const mb = tg.MainButton;
    const cb = () => handler.current();
    mb.onClick(cb);
    return () => {
      mb.offClick(cb);
      mb.hideProgress();
      mb.hide();
    };
  }, []);

  useEffect(() => {
    if (!inTelegram || !tg) return;
    const mb = tg.MainButton;
    const tp = tg.themeParams;
    const active = !disabled && !loading;
    mb.setParams({
      text,
      is_visible: true,
      is_active: active,
      color: active ? (tp.button_color ?? '#2481cc') : (tp.hint_color ?? '#999999'),
      text_color: tp.button_text_color ?? '#ffffff',
    });
    if (loading) mb.showProgress(false);
    else mb.hideProgress();
  }, [text, disabled, loading]);

  if (inTelegram) return null;
  return (
    <>
      <div className="bottom-spacer" aria-hidden />
      <div className="bottom-bar">
        <button type="button" className="btn btn-primary btn-block" onClick={onClick} disabled={disabled || loading} aria-busy={loading}>
          {loading ? <span className="spinner spinner-inline" aria-label="Отправка" /> : text}
        </button>
      </div>
    </>
  );
}
