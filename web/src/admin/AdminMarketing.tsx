import { useState,useEffect } from 'react';
import { api } from '../api';
import { productLabels } from '../productTypes';
import { formatRub } from '../format';

interface Offer {sku:string|null; id:number; title:string; code:string|null; amount:number; kind:string; expires:string; enabled:number}
export function AdminPromotions(){
  const [offers,setOffers]=useState<Offer[]>([]), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  const load=()=>api<{offers:Offer[]}>('/api/admin/promotions').then(r=>setOffers(r.offers));
  useEffect(()=>{load().catch(e=>setError(e.message));},[]);
  const [kind,setKind]=useState('percent');
  return <section className="card stack"><h2>Скидки и промокоды</h2>
    <p>Пустой промокод означает автоматическую скидку. В корзине применяется самая выгодная из доступных скидок.</p>
    <form className="form" onSubmit={async e=>{
      e.preventDefault(); const form=e.currentTarget, data=new FormData(form);
      const str=(name:string)=>String(data.get(name)??'').trim();
      const number=(name:string)=>Number(str(name))||null;
      setBusy(true);setError('');
      try{
        await api('/api/admin/promotions',{body:{title:str('title'), code:str('code')||null, kind,
          amount:Math.round(Number(str('amount'))*(kind==='fixed'?100:1)), expires:new Date(str('expires')+':00+03:00').toISOString(),
          minimum:Math.round(Number(str('minimum'))*100),max_uses:number('limit'),per_user:number('user'),sku:str('sku'),
          category:str('category')||null,system:str('system')||null}});
        form.reset();setKind('percent');await load();
      }catch(err){setError((err as Error).message);}finally{setBusy(false);}
    }}>
      <label className="field">Название акции<input className="input" name="title" required maxLength={100}/></label>
      <label className="field">Промокод (по желанию)<input className="input" name="code" pattern="[A-Za-z0-9_\-]+" maxLength={32}/></label>
      <label className="field">Скидка<select className="input" value={kind} onChange={e=>setKind(e.target.value)}><option value="percent">Проценты</option><option value="fixed">Рубли</option></select>
        <input className="input" name="amount" type="number" step={kind==='percent'?1:0.01} min={kind==='percent'?1:0.01} max={kind==='percent'?100:100000000} required/></label>
      <label className="field">Действует до (Москва)<input className="input" name="expires" type="datetime-local" required/></label>
      <label className="field">Категория<select className="input" name="category"><option value="">Все категории</option>{Object.entries(productLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label className="field">Платформа<select className="input" name="system"><option value="">Все платформы</option>{['PS3','PS4','PS5','switch'].map(v=><option key={v} value={v}>{v==='switch'?'Nintendo Switch 2':v}</option>)}</select></label>
      <label className="field">Артикул конкретного товара<input className="input" name="sku" maxLength={64} placeholder="Все товары" /></label>
      {([['minimum','Минимальная сумма корзины, ₽'],['limit','Лимит применений'],['user','Лимит на Telegram-покупателя']] as const).map(([name,label])=><label className="field" key={name}>{label}<input className="input" type="number" min="1" step={name==='minimum'?0.01:1} name={name}/></label>)}
      <button className="btn btn-primary" disabled={busy}>Создать акцию</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {offers.map(p=><article key={p.id}><strong>{p.title}</strong> · {p.kind==='percent'?p.amount+'%':formatRub(p.amount)} · {p.code??'Автоматическая'}
      {p.sku && <p>Артикул {p.sku}</p>}
      <p>До {new Date(p.expires).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</p>
      {!p.enabled?'Остановлена':Date.parse(p.expires)<=Date.now()?'Завершена':<button className="btn btn-secondary" disabled={busy} onClick={async()=>{setBusy(true);try{await api('/api/admin/promotions/'+p.id+'/stop',{method:'POST'});await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>Остановить</button>}</article>)}
  </section>;
}
export function AdminActivity(){
  const [query,setQuery]=useState(''),[date,setDate]=useState('');
  const [rows,setRows]=useState<{at:string;actor:string;action:string;detail:string}[]>([]), [error,setError]=useState(''), [offset,setOffset]=useState(0),[actor,setActor]=useState('');
  useEffect(()=>{let alive=true;setError('');
    api<{entries:typeof rows}>('/api/admin/activity',{query:{offset,query,date,actor:actor.trim()?'admin:tg:'+actor.trim():''}})
      .then(r=>{if(alive)setRows(r.entries);}).catch(e=>{if(alive)setError(e.message);});return ()=>{alive=false;};
  },[offset,actor,query,date]);
  return <section className="card stack"><h2>Журнал действий</h2><label>Telegram ID сотрудника<input className="input" value={actor} onChange={e=>{setActor(e.target.value);setOffset(0);}}/></label>
    <label>Действие или номер объекта<input className="input" value={query} onChange={e=>{setQuery(e.target.value);setOffset(0);}}/></label>
    <label>Дата (Москва)<input type="date" className="input" value={date} onChange={e=>{setDate(e.target.value);setOffset(0);}}/></label>
    {error && <p role="alert">{error}</p>}{!rows.length && !error && <p>Записей пока нет</p>}
    {rows.map((r,i)=><article key={i}><strong>{r.action}</strong><p>{r.detail}</p><small>{new Date(r.at).toLocaleString('ru-RU')} · {r.actor.replace('admin:tg:','Telegram ID ').replace('admin:password','Вход по паролю')}</small></article>)}
    <div><button disabled={!offset} onClick={()=>setOffset(offset-50)}>Назад</button> <button disabled={rows.length<50} onClick={()=>setOffset(offset+50)}>Далее</button></div></section>;
}
