import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useCart } from '../cart';
import { BottomAction } from '../components/BottomAction';
import { Empty, Loading } from '../components/States';
import { formatRub, uuid } from '../format';
import { useShop } from '../shop';
import { ensureWriteAccess, haptic, inTelegram, unsafeUser } from '../telegram';
import type { PublicOrder } from '../types';
import { useCartCheck } from './CartPage';

type Fields = 'customerName' | 'contact' | 'deliveryAddress' | 'comment';

export function CheckoutPage() {
  const cart = useCart();
  const navigate = useNavigate();
  const { config } = useShop();
  const [promoCode,setPromoCode]=useState('');
  const { check, loading: checking, error:quoteError } = useCartCheck(promoCode);
  const tgUser = unsafeUser(); // только для предзаполнения; сервер берёт пользователя из проверенных initData

  const [name, setName] = useState(tgUser?.first_name ?? '');
  const [contact, setContact] = useState(tgUser?.username ? `@${tgUser.username}` : '');
  const [method, setMethod] = useState<'pickup' | 'delivery'>('pickup');
  const [address, setAddress] = useState('');
  const [comment, setComment] = useState('');
  const [notify, setNotify] = useState(inTelegram);
  const [errors, setErrors] = useState<Partial<Record<Fields, string>>>({});
  const [formError, setFormError] = useState<{ text: string; toCart?: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Один ключ на попытку оформления: повторное нажатие не создаст второй заказ.
  const requestId = useRef(uuid());
  const handoff = useRef({signature:'', id:'', at:0});
  const formRef = useRef<HTMLFormElement>(null);

  if (cart.items.length === 0) {
    return (
      <Empty icon="🛒" title="Корзина пуста">
        <Link to="/" className="btn btn-primary">
          Перейти в каталог
        </Link>
      </Empty>
    );
  }

  const viaChat = !inTelegram && Boolean(config?.telegramEnabled);
  const anonymousBlocked = !viaChat && !inTelegram && config && !config.allowAnonymousOrders;

  function validate(): boolean {
    const e: Partial<Record<Fields, string>> = {};
    if (name.trim().length < 2) e.customerName = 'Укажите имя (минимум 2 символа)';
    if (contact.trim().length < 3) e.contact = 'Укажите телефон или @username для связи';
    if (method === 'delivery' && address.trim().length < 5) e.deliveryAddress = 'Укажите адрес доставки';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function submit(ev?: FormEvent) {
    ev?.preventDefault();
    if (submitting || checking || !check?.ok) return;
    setFormError(null);
    if (!validate()) {
      haptic('error');
      return;
    }
    setSubmitting(true);
    try {
      // Telegram спросит разрешение один раз; без него бот не сможет написать о статусе заказа.
      const notifyStatus = notify && inTelegram ? await ensureWriteAccess() : false;
      const body = {
          clientRequestId: requestId.current,
          items: cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
          customerName: name,
          contact,
          deliveryMethod: method,
          deliveryAddress: method === 'delivery' ? address : null,
          comment,
          notifyStatus, promoCode,
          expectedTotalKopecks: check?.totalKopecks,
      };
      if (viaChat) {
        const signature=JSON.stringify(body);
        if (signature!==handoff.current.signature || Date.now()-handoff.current.at>=1800000) {
          handoff.current={signature,id:uuid(),at:Date.now()};
        }
        const {url}=await api<{url:string}>('/api/chat-checkout',{body:{...body,clientRequestId:handoff.current.id}});
        window.location.assign(url);
        return;
      }
      const {order}=await api<{order:PublicOrder}>('/api/orders',{body});
      haptic('success');
      cart.clear();
      navigate('/order/done', { replace: true, state: { order } });
    } catch (e) {
      haptic('error');
      if (e instanceof ApiError) {
        if (e.code === 'VALIDATION' && e.details?.fields) setErrors(e.details.fields as Partial<Record<Fields, string>>);
        if (e.code === 'STOCK_CONFLICT' || e.code === 'PRICE_CHANGED') {
          requestId.current = uuid(); // заказ не создан — следующая попытка новая
          setFormError({ text: e.message, toCart: true });
        } else setFormError({ text: e.message });
      } else setFormError({ text: 'Не удалось отправить заказ' });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="page">
      <h1 className="page-title">Оформление заказа</h1>

      <div className="card">
        <h2 className="section-title">Ваш заказ</h2>
        <label className="field">Промокод<input className="input" value={promoCode} maxLength={32} onChange={e=>setPromoCode(e.target.value)} /></label>
        {quoteError ? <p role="alert">{quoteError}</p> : !check ? (
          <Loading text="Проверяем наличие…" />
        ) : (
          <>
            <ul className="summary">
              {check.lines.map((l) => (
                <li key={l.productId} className={l.problem ? 'has-problem' : ''}>
                  <span>
                    {l.title} × {l.requested}
                  </span>
                  <span>{l.problem ? 'нет в нужном количестве' : formatRub(l.unitPriceKopecks * l.requested)}</span>
                </li>
              ))}
            </ul>
            {check.promotion.discount > 0 && <p>{check.promotion.title} · скидка {formatRub(check.promotion.discount)}</p>}
            <div className="total-row">
              <span>Итого</span>
              <b>{formatRub(check.totalKopecks)}</b>
            </div>
            {!check.ok && (
              <div className="notice notice-error">
                Наличие изменилось. <Link to="/cart">Вернитесь в корзину</Link>, чтобы исправить количество.
              </div>
            )}
          </>
        )}
      </div>

      <form ref={formRef} className="card form" onSubmit={submit} noValidate>
        <h2 className="section-title">Контакты</h2>
        <label className="field">
          <span className="label">Имя *</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="given-name" aria-invalid={!!errors.customerName} />
          {errors.customerName && <span className="field-error">{errors.customerName}</span>}
        </label>
        <label className="field">
          <span className="label">Телефон или Telegram для связи *</span>
          <input className="input" value={contact} onChange={(e) => setContact(e.target.value)} maxLength={120} placeholder="+7… или @username" aria-invalid={!!errors.contact} />
          {errors.contact && <span className="field-error">{errors.contact}</span>}
        </label>

        <fieldset className="field">
          <legend className="label">Способ получения *</legend>
          <div className="segmented">
            <label className={method === 'pickup' ? 'active' : ''}>
              <input type="radio" name="method" value="pickup" checked={method === 'pickup'} onChange={() => setMethod('pickup')} />
              Самовывоз
            </label>
            <label className={method === 'delivery' ? 'active' : ''}>
              <input type="radio" name="method" value="delivery" checked={method === 'delivery'} onChange={() => setMethod('delivery')} />
              Доставка
            </label>
          </div>
          <span className="muted small">
            {method === 'pickup' ? 'Место и время самовывоза продавец сообщит при подтверждении.' : 'Стоимость и сроки доставки продавец сообщит при подтверждении.'}
          </span>
        </fieldset>

        {method === 'delivery' && (
          <label className="field">
            <span className="label">Адрес доставки *</span>
            <textarea className="input" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} autoComplete="street-address" aria-invalid={!!errors.deliveryAddress} />
            {errors.deliveryAddress && <span className="field-error">{errors.deliveryAddress}</span>}
          </label>
        )}

        <label className="field">
          <span className="label">Комментарий к заказу</span>
          <textarea className="input" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} placeholder="Удобное время, вопросы продавцу" />
        </label>

        {inTelegram && (
          <label className="check">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            Сообщать о статусе заказа в Telegram
          </label>
        )}

        {formError && (
          <div className="notice notice-error" role="alert">
            {formError.text} {formError.toCart && <Link to="/cart">Открыть корзину</Link>}
          </div>
        )}
        {anonymousBlocked && <div className="notice notice-warning">Оформить заказ можно только из Telegram.</div>}
        {viaChat && <p>Проверьте корзину и подтвердите заказ в чате бота. Бот пришлёт номер заказа и контакт продавца для оплаты.</p>}
        {!viaChat && config?.sellerUsername && (
          <div className="notice notice-info">
            После отправки заказа вы перейдёте в Telegram к администратору магазина <b>@{config.sellerUsername}</b> для оплаты.
          </div>
        )}
        <p className="muted small">
          Мы сохраняем только данные из этой формы{inTelegram ? ' и ваш Telegram ID' : ''}, чтобы продавец мог связаться с вами по заказу.
        </p>
        {/* Скрытая кнопка позволяет отправить форму клавишей Enter */}
        <button type="submit" hidden />
      </form>

      <BottomAction
        text={viaChat ? 'Отправить корзину боту' : check ? `Отправить заказ · ${formatRub(check.totalKopecks)}` : 'Отправить заказ'}
        onClick={() => void submit()}
        disabled={!check || !check.ok || Boolean(anonymousBlocked)}
        loading={submitting || (checking && !check)}
      />
    </div>
  );
}
