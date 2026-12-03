/**
 * Обёртка над официальным Telegram Web Apps SDK (telegram-web-app.js, подключён в index.html).
 * Вне Telegram объект WebApp может существовать, но initData пустые — тогда работаем как обычный сайт.
 */
type WebApp = Window['Telegram']['WebApp'];

export const tg: WebApp | null = typeof window !== 'undefined' ? (window.Telegram?.WebApp ?? null) : null;

/** true, только если Mini App действительно открыт внутри Telegram. */
export const inTelegram = Boolean(tg && tg.initData);

export function supports(version: string): boolean {
  return Boolean(inTelegram && tg && tg.isVersionAtLeast(version));
}

/** Подписанная строка initData для заголовка Authorization: tma ... (проверяется на сервере). */
export function getInitData(): string {
  return inTelegram && tg ? tg.initData : '';
}

/** Данные пользователя БЕЗ проверки — только для предзаполнения формы, не для доступа. */
export function unsafeUser() {
  return inTelegram ? (tg?.initDataUnsafe.user ?? null) : null;
}

function applyColorScheme() {
  if (inTelegram && tg) document.documentElement.dataset.theme = tg.colorScheme;
}

export function initTelegram() {
  if (!inTelegram || !tg) return;
  tg.ready();
  tg.expand();
  applyColorScheme();
  tg.onEvent('themeChanged', applyColorScheme);
  if (supports('6.9')) {
    tg.setHeaderColor('secondary_bg_color');
    tg.setBackgroundColor('secondary_bg_color');
  }
  // Чтобы прокрутка каталога не сворачивала Mini App.
  if (supports('7.7')) tg.disableVerticalSwipes();
}

export function haptic(type: 'success' | 'error' | 'warning' | 'light') {
  if (!supports('6.1') || !tg) return;
  try {
    if (type === 'light') tg.HapticFeedback.impactOccurred('light');
    else tg.HapticFeedback.notificationOccurred(type);
  } catch {
    /* не критично */
  }
}

/** Открывает личный чат с продавцом. text — черновик сообщения (поддерживается ссылками t.me/<username>?text=). */
export function openSellerChat(username: string, text?: string) {
  const url = `https://t.me/${encodeURIComponent(username)}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  if (inTelegram && tg) tg.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

export function confirmDialog(message: string): Promise<boolean> {
  if (supports('6.2') && tg) return new Promise((resolve) => tg.showConfirm(message, (ok: boolean) => resolve(ok)));
  return Promise.resolve(window.confirm(message));
}

/**
 * Разрешение боту писать пользователю (для уведомлений о статусе заказа).
 * Если уже разрешено или API недоступен — сразу возвращает результат без окна.
 */
export function ensureWriteAccess(): Promise<boolean> {
  if (!inTelegram || !tg) return Promise.resolve(false);
  if (tg.initDataUnsafe.user?.allows_write_to_pm) return Promise.resolve(true);
  if (!supports('6.9')) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      tg.requestWriteAccess((ok: boolean) => resolve(ok));
    } catch {
      resolve(false);
    }
  });
}
