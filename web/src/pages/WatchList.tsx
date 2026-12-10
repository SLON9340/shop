import { useState,useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
type Watch={product_id:number;title:string;favorite:number;stock_alert:number;price_alert:number};
const list=()=>api<{items:Watch[]}>('/api/watches');
export function WatchList(){
  const [rows,set]=useState<Watch[]>([]),[error,fail]=useState(''),[loaded,ready]=useState(false);
  useEffect(()=>{list().then(r=>set(r.items)).catch(e=>fail(e.message)).finally(()=>ready(true));},[]);
  return <section className="page stack"><h1>Избранное и подписки</h1>{error && <p role="alert">{error}</p>}
    {loaded && !error && !rows.length && <p>Сохраните интересующий товар в его карточке.</p>}
    {rows.map(r=><Link className="card" key={r.product_id} to={'/product/'+r.product_id}>{r.title}
      <small>{r.stock_alert?' · Жду поступления':''}{r.price_alert?' · Следить за ценой':''}</small></Link>)}</section>;
}
export function WatchControls({id,stock}:{id:number;stock:number}){
  const [row,set]=useState<Watch>(),[busy,lock]=useState(true),[error,fail]=useState('');
  useEffect(()=>{list().then(r=>{set(r.items.find(v=>v.product_id===id));lock(false);}).catch(e=>fail(e.message));},[id]);
  async function toggle(key:'favorite'|'price_alert'|'stock_alert'){
    const next={favorite:!!row?.favorite,price_alert:!!row?.price_alert,stock_alert:!!row?.stock_alert};
    next[key]=!next[key]; if(!next.favorite) next.price_alert=false;
    lock(true);fail('');
    try{await api('/api/watches/'+id,{method:'PUT',body:next});set({product_id:id,title:'',favorite:+next.favorite,price_alert:+next.price_alert,stock_alert:+next.stock_alert});}
    catch(e){fail((e as Error).message);}finally{lock(false);}
  }
  return <div className="stack"><button className="btn btn-secondary" disabled={busy} onClick={()=>toggle('favorite')}>{row?.favorite?'Убрать из избранного':'♡ В избранное'}</button>
    {!!row?.favorite && <label><input type="checkbox" checked={!!row.price_alert} disabled={busy} onChange={()=>toggle('price_alert')}/> Сообщать о снижении цены</label>}
    {(!stock || !!row?.stock_alert) && <label><input type="checkbox" disabled={busy} checked={!!row?.stock_alert} onChange={()=>toggle('stock_alert')}/> Сообщить о поступлении</label>}
    {error && <p role="alert">{error}</p>}</div>;
}
