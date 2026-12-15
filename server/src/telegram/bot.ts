import { chatCheckout } from './chatCheckout.js';
import crypto from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import type { AppConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { formatRub } from '../money.js';
import { runBackup } from '../services/backup.js';
import { importReceipt, type CreatedReceipt } from '../services/receipts.js';
import { MAX_BATCH_BYTES, MAX_RECEIPT_BYTES, type InvoiceFile } from '../services/invoiceImport.js';
import { requireVision } from '../services/visionOcr.js';
import { webhookSecret, type TelegramApi } from './botApi.js';
import { escapeHtml } from './notify.js';
import { addAlbumPage, albumAnswer, completeAlbum, type TelegramAttachment } from './invoiceAlbums.js';

interface TgUser {
  id: number;
  is_bot?: boolean;
  username?: string;
}
interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
  photo?: { file_id: string; width: number; height: number; file_size?: number }[];
  media_group_id?: string;
  reply_to_message?: { message_id: number; media_group_id?: string; text?: string; from?: TgUser };
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

function appBase(config: AppConfig): string | null {
  return config.appUrl?.startsWith('https://') ? config.appUrl.replace(/\/$/, '') : null;
}

function webAppButton(config: AppConfig, text: string, pathname: string) {
  const base = appBase(config);
  return base ? { text, web_app: { url: `${base}${pathname}` } } : null;
}

function keyboard(...buttons: ({ text: string } | null)[]) {
  const rows = buttons.filter((b): b is { text: string } => b !== null).map((b) => [b]);
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

function catalogKeyboard(config: AppConfig, admin: boolean) {
  const base = appBase(config);
  if (!base) return {};
  const link = (text: string, path: string) => ({ text, web_app: { url: base + path } });
  const category = (text: string, type: string) => link(text, '/?productType=' + type);
  const rows = [
    [link('Открыть ' + config.shopName, '/')],
    ['PS3', 'PS4', 'PS5'].map(g => link(g, '/?platform=playstation&generation=' + g)),
    [link('Nintendo Switch 2', '/?platform=switch')],
    [link('Уценка', '/clearance')],
    [category('Игры', 'game'), category('Консоли', 'console')],
    [category('Геймпады', 'controller'), category('Зарядки', 'charger'), category('Аксессуары', 'accessory')],
    [category('SSD-накопители', 'ssd')],
    [category('Аккаунты PSN', 'psn'), category('Подписки PS Plus', 'ps_plus')],
  ];
  if (admin) rows.push([link('Управление товарами', '/admin'), link('Поступления', '/admin/receipts')]);
  return { reply_markup: { inline_keyboard: rows } };
}

export function receiptReplyText(r: CreatedReceipt, shopName: string): string {
  if (r.duplicate) {
    return r.status === 'applied'
      ? `ℹ️ Эта накладная уже загружалась и проведена (поступление №${r.id}). Повторно остатки не добавлены.`
      : `ℹ️ Эта накладная уже загружена — черновик поступления №${r.id}. Откройте его, проверьте и проведите.`;
  }
  const lines = [`📦 <b>Поступление №${r.id}</b> — черновик (${escapeHtml(shopName)})`];
  if (r.itemsCount === 0) {
    lines.push('', 'Позиции распознать не удалось. Откройте черновик и внесите их вручную.');
  } else {
    lines.push(
      '',
      `Распознано позиций: ${r.itemsCount} на ${formatRub(r.totalCostKopecks)} (закупка).`,
      `Пополнение существующих товаров: ${r.restockCount}`,
      `Новые товары: ${r.createCount}`,
      '',
      'Остатки ещё не изменены. Проверьте позиции, укажите цены продажи и обложки для новых товаров и нажмите «Провести».',
    );
  }
  for (const w of r.warnings.slice(0, 5)) lines.push(`⚠️ ${escapeHtml(w)}`);
  if (r.warnings.length > 5) lines.push('Остальные предупреждения — в черновике.');
  return lines.join('\n');
}

/** Обработка одного обновления от Telegram. Ошибки не выбрасываются наружу. */
export async function handleUpdate(ctx: AppContext, api: TelegramApi, update: TgUpdate, log: FastifyBaseLogger): Promise<void> {
  const { config, db } = ctx;
  const msg = update.message;
  if (!msg?.from || msg.from.is_bot) return;
  // Работаем только в личных сообщениях: в группах бот лишь отправляет уведомления.
  if (msg.chat.type !== 'private') return;

  const isAdmin = config.adminTelegramIds.has(msg.from.id);
  const reply = (text: string, extra: Record<string, unknown> = {}) =>
    api.call('sendMessage', {
      chat_id: msg.chat.id,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
      ...extra,
    });
  const shopButton = webAppButton(config, `Открыть ${config.shopName}`, '/');
  const receiptsButton = webAppButton(config, 'Поступления', '/admin/receipts');

  try {
    const answer = albumAnswer(msg.text ?? '', msg.reply_to_message);
    if (msg.document || msg.photo?.length || answer) {
      if (!isAdmin) {
        await reply('Загрузка накладных доступна только администраторам магазина.', keyboard(shopButton));
        return;
      }
      const owner = { chatId: msg.chat.id, adminId: msg.from.id };
      const label = (msg.caption ?? '').trim().toLowerCase();
      const mode = answer?.mode ?? (label === 'диск' ? 'cover' : label === 'стопка' ? 'stack' : 'invoice');
      let attachments: TelegramAttachment[];
      if (answer) {
        requireVision(config);
        attachments = completeAlbum(db, owner, answer);
      } else {
        const photo = msg.photo?.length ? msg.photo.reduce((best, p) => p.width * p.height > best.width * best.height ? p : best) : undefined;
        const file = msg.document ?? photo;
        if (!file) return;
        const attachment = { file_id: file.file_id, filename: msg.document?.file_name ?? null };
        if ((file.file_size ?? 0) > MAX_RECEIPT_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE', 'Файл больше 10 МБ.');
        if (photo || msg.media_group_id) requireVision(config);
        if (msg.media_group_id) {
          if (addAlbumPage(db, owner, msg.media_group_id, msg.message_id, attachment)) {
            await reply(`Альбом №${msg.message_id}. Сколько в нём фото? Для накладной ответьте числом, для дисков — «диск 2» или «стопка 2», указав своё число. По нему я проверю комплект и создам один черновик.`, { reply_markup: { force_reply: true } });
          }
          return;
        }
        attachments = [attachment];
      }
      const files: InvoiceFile[] = [];
      let total = 0;
      for (const attachment of attachments) {
        const info = await api.call<{ file_path?: string }>('getFile', { file_id: attachment.file_id });
        if (!info.file_path) throw new Error('getFile без file_path');
        const bytes = await api.downloadFile(info.file_path, MAX_RECEIPT_BYTES);
        total += bytes.length;
        if (total > MAX_BATCH_BYTES) throw new HttpError(413, 'BATCH_LIMIT', 'Общий размер файлов превышает 30 МБ.');
        files.push({ bytes, filename: attachment.filename });
      }
      const created = await importReceipt(db, config.receiptsDir, files, config, { source: 'telegram', mode, actor: `admin:tg:${msg.from.id}` });
      await reply(
        receiptReplyText(created, config.shopName),
        keyboard(webAppButton(config, created.status === 'applied' ? 'Посмотреть поступление' : 'Проверить и провести', `/admin/receipts/${created.id}`)),
      );
      return;
    }

    if (isAdmin && /^\/backup(@\w+)?\b/.test(msg.text ?? '')) {
      await reply('Делаю резервную копию базы…');
      const r = await runBackup(db, config, api, log, [msg.chat.id]);
      if (r.sent === 0) await reply('Не получилось отправить файл копии. Копия сохранена на сервере.');
      return;
    }

    if (isAdmin) {
      await reply(
        'Пришлите накладную или фото дисков. Для обложки подпишите фото «диск», для корешков — «стопка». Я распознаю позиции и подготовлю черновик.\n' +
          'Резервная копия базы приходит сюда каждую ночь; сделать её сейчас — команда /backup.',
        catalogKeyboard(config, true),
      );
    } else {
      await reply(`Здравствуйте! Выберите платформу или раздел магазина ${escapeHtml(config.shopName)}.`, catalogKeyboard(config, false));
    }
  } catch (err) {
    if (err instanceof HttpError) {
      await reply(escapeHtml(err.message), keyboard(receiptsButton)).catch(() => {});
      return;
    }
    log.warn({ err: (err as Error).message }, 'Ошибка обработки сообщения боту');
    await reply('Что-то пошло не так при обработке. Попробуйте ещё раз или внесите поступление вручную.', keyboard(receiptsButton)).catch(() => {});
  }
}

export async function telegramWebhookRoutes(app: FastifyInstance, ctx: AppContext, api: TelegramApi | null) {
  const { config } = ctx;
  const seen: number[] = [];

  app.post('/api/telegram/webhook', async (req, reply) => {
    if (!api || !config.botToken) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Не найдено' } });
    const got = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''));
    const want = Buffer.from(webhookSecret(config.botToken));
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Неверный секрет' } });
    }
    const update = req.body as TgUpdate;
    if (!update || typeof update.update_id !== 'number') return { ok: true };
    const callback = (req.body as {callback_query?: {id:string;data?:string;from:{id:number;first_name:string};message?:{chat:{id:number};message_id:number}}}).callback_query;
    if (callback) {
      const buy=/^buy:([A-Za-z0-9_-]{32}):(\d+)$/.exec(callback.data??'');
      if (buy && callback.message?.chat.id===callback.from.id) {
        await api.call('answerCallbackQuery',{callback_query_id:callback.id}).catch(()=>{});
        await chatCheckout(ctx,api,callback.from,buy[1]!,Number(buy[2]),req.log);
        return {ok:true};
      }
      const match = /^claim:(\d+)$/.exec(callback.data ?? '');
      const msg = callback.message;
      let text = 'Доступно администраторам группы';
      if (match && msg && String(msg.chat.id) === config.ownerChatId && config.adminTelegramIds.has(callback.from.id)) {
        const id = Number(match[1]);
        const actor = callback.from.first_name.slice(0,40) + ' (' + callback.from.id + ')';
        ctx.db.prepare("UPDATE orders SET assignee=? WHERE id=? AND assignee IS NULL AND status='new'").run(actor,id);
        const row = ctx.db.prepare('SELECT assignee FROM orders WHERE id=?').get(id) as {assignee:string|null}|undefined;
        text = row?.assignee ? 'Ответственный: '+row.assignee : 'Заказ уже закрыт для назначения';
        await api.call('editMessageReplyMarkup',{chat_id:msg.chat.id,message_id:msg.message_id,reply_markup:{inline_keyboard:[[{text,callback_data:'owner:'+id}]]}}).catch(()=>{});
      } else if (callback.data?.startsWith('owner:')) text='Ответственный указан в сообщении';
      await api.call('answerCallbackQuery',{callback_query_id:callback.id,text});
      return {ok:true};
    }
    const start=/^\/start(?:@\w+)? cart_([A-Za-z0-9_-]{32})$/.exec(update.message?.text??'');
    const msg=update.message;
    if (start && msg?.from && msg.chat.type==='private' && msg.chat.id===msg.from.id) {
      await chatCheckout(ctx,api,msg.from,start[1]!,null,req.log);
      return {ok:true};
    }
    // Telegram повторяет доставку, если ответ задержался: одно обновление обрабатываем один раз.
    if (seen.includes(update.update_id)) return { ok: true };
    seen.push(update.update_id);
    if (seen.length > 500) seen.shift();
    await handleUpdate(ctx, api, update, req.log);
    return { ok: true };
  });
}

/** Регистрирует вебхук бота при запуске. Без https APP_URL — пропускаем. */
export async function registerWebhook(config: AppConfig, api: TelegramApi, log: FastifyBaseLogger): Promise<void> {
  const base = appBase(config);
  if (!config.botToken || !base || !config.telegramWebhook) return;
  try {
    await api.call('setWebhook', {
      url: `${base}/api/telegram/webhook`,
      secret_token: webhookSecret(config.botToken),
      allowed_updates: ['message','callback_query'],
      max_connections: 5,
    });
    log.info('Вебхук Telegram-бота зарегистрирован: бот принимает накладные от администраторов');
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'Не удалось зарегистрировать вебхук Telegram-бота');
  }
}
