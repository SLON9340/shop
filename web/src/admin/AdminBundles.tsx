import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {api} from '../api';
import {parseRubToKopecks} from '../format';
export function AdminBundles(){
  const [parts,set]=useState([{sku:'',quantity:1},{sku:'',quantity:1}]);
  const [items,demand]=useState<{sku:string;title:string;waiting:number}[]>([]);
  const [error,fail]=useState(''),[busy,lock]=useState(false),[id,created]=useState(0);
  useEffect(()=>{api<{items:typeof items}>('/api/admin/demand').then(r=>demand(r.items)).catch(e=>fail(e.message));},[]);
  return <section className="card stack"><h2>Ожидают поступления</h2>{items.length?items.map(p=><div key={p.sku}>{p.title} · {p.sku} · ждут {p.waiting}</div>):<p>Подписок пока нет</p>}
  <h2>Новый комплект</h2><form className="form" onSubmit={async e=>{
    e.preventDefault();const form=e.currentTarget, data=new FormData(form);lock(true);fail('');created(0);
    try{const r=await api<{id:number}>('/api/admin/bundles',{body:{title:data.get('title'),price:parseRubToKopecks(String(data.get('price'))),parts}});
      created(r.id);form.reset();set([{sku:'',quantity:1},{sku:'',quantity:1}]);}catch(e){fail((e as Error).message);}finally{lock(false);}
  }}>
  <label>Название комплекта<input className="input" name="title" required/></label>
  {parts.map((p,i)=><div className="row" key={i}><label>Артикул<input className="input" required value={p.sku} onChange={e=>set(parts.map((v,j)=>j===i?{...v,sku:e.target.value}:v))}/></label>
  <label>Количество<input className="input" type="number" required min={1} max={1000} value={p.quantity||''} onChange={e=>set(parts.map((v,j)=>j===i?{...v,quantity:Number(e.target.value)}:v))}/></label>
  {parts.length>2 && <button type="button" onClick={()=>set(parts.filter((_,j)=>j!==i))}>Убрать</button>}</div>)}
  <button type="button" className="btn btn-secondary" onClick={()=>set([...parts,{sku:'',quantity:1}])}>Добавить компонент</button>
  <label>Цена комплекта, ₽<input className="input" inputMode="decimal" name="price" required/></label><button className="btn btn-primary" disabled={busy}>Создать комплект</button></form>
  {!!id && <Link to={'/product/'+id}>Открыть созданный комплект</Link>}{error && <p role="alert">{error}</p>}</section>;
}
