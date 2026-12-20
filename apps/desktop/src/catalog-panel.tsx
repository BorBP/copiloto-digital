import {useEffect,useState} from 'react';
import {productCreateSchema,productUpdateSchema,type Product,type ProductCategory,type Role} from '@copiloto/contracts';
import type {Write} from './api';
import {money} from './presentation';

const categories:Record<ProductCategory,string>={rolls:'Rolls',handrolls:'Handrolls',nigiri_sashimi:'Nigiri y sashimi',combos:'Combos y tablas',entradas:'Entradas',bebidas:'Bebidas',salsas:'Salsas',postres:'Postres',otros:'Otros'};
const saleLabels={available:'Disponible',unavailable:'Agotado',scheduled:'Programada',expired:'Vencida',archived:'Archivado'};
const date=(value:string|null|undefined)=>value?new Date(value).toLocaleString('es-CL'):'';

export function CatalogPanel({products,role,disabled,onWrite,onDirtyChange}:{products:Product[];role:Role;disabled:boolean;onWrite:(write:Write)=>Promise<boolean>;onDirtyChange:(dirty:boolean)=>void}){
  const [editing,setEditing]=useState<Product|null|undefined>();
  const [search,setSearch]=useState('');const [category,setCategory]=useState('all');const [filter,setFilter]=useState('active');
  const admin=role==='admin';
  useEffect(()=>{onDirtyChange(editing!==undefined);return()=>onDirtyChange(false);},[editing,onDirtyChange]);
  const selected=products.filter(p=>(filter==='all'||filter==='archived'?filter==='all'||p.active===false:p.active!==false)&&
    (filter!=='promotions'||p.isPromotion)&&(category==='all'||(p.category??'otros')===category)&&
    (!search.trim()||[p.name,p.sku,p.description??''].join(' ').toLocaleLowerCase('es').includes(search.trim().toLocaleLowerCase('es'))));
  return <>
    {editing!==undefined&&<ProductEditor key={editing?.id??'new'} product={editing} disabled={disabled} onClose={()=>setEditing(undefined)} onSave={async body=>{
      const saved=await onWrite({path:editing?'/products/'+editing.id:'/products',method:editing?'PATCH':'POST',body});if(saved)setEditing(undefined);return saved;
    }}/>}
    <section className="panel catalog-panel"><div className="section-header"><div><h2>Productos del local</h2><p>Carta de sushi, tablas y promociones. Los precios finales se guardan en pesos chilenos.</p></div>
      {admin&&<button className="primary" disabled={disabled||editing!==undefined} onClick={()=>setEditing(null)}>+ Nuevo producto o promoción</button>}</div>
      {!admin&&<p className="catalog-help">Administración puede crear productos y editar precios y promociones. Puedes actualizar la disponibilidad del local.</p>}
      <div className="catalog-filters"><label>Buscar producto<input aria-label="Buscar producto" type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nombre, SKU o composición"/></label>
        <label>Categoría<select aria-label="Categoría" value={category} onChange={e=>setCategory(e.target.value)}><option value="all">Todas las categorías</option>{Object.entries(categories).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label>Mostrar catálogo<select aria-label="Mostrar catálogo" value={filter} onChange={e=>setFilter(e.target.value)}><option value="active">Productos activos</option><option value="promotions">Promociones</option><option value="archived">Archivados</option><option value="all">Todos</option></select></label></div>
      <div className="table-container"><table><caption className="visually-hidden">Catálogo y disponibilidad actual</caption><thead><tr><th>Producto y composición</th><th>Precio final</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>{selected.map(p=>{
        const state=p.saleStatus??(p.available?'available':'unavailable');const stock=p.stockAvailable??p.available;
        return <tr key={p.id} data-product-id={p.id}><td><strong>{p.name}</strong><span className="product-id">{p.sku} · {categories[p.category??'otros']}{p.pieces?' · '+p.pieces+' piezas':''}</span>
          {p.description&&<p className="catalog-description">{p.description}</p>}<p className="catalog-description">Alérgenos registrados: {p.allergens?.length?p.allergens.join(', '):'Sin ficha; requiere consulta al local'}</p>{p.isPromotion&&<><span className="badge badge-success">Promoción</span><p className="catalog-dates">{p.promotionStartsAt?'Desde '+date(p.promotionStartsAt):'Sin fecha inicial'} · {p.promotionEndsAt?'Hasta '+date(p.promotionEndsAt):'Sin fecha de término'}</p></>}</td>
          <td className="catalog-price">{money(p.priceClp)}</td><td><span className={`badge ${state==='available'?'badge-success':'badge-warning'}`}>{saleLabels[state]}</span></td>
          <td><div className="card-actions">{admin&&<button disabled={disabled||editing!==undefined} aria-label={'Editar: '+p.name} onClick={()=>setEditing(p)}>Editar</button>}
            <button disabled={disabled||editing!==undefined||p.active===false} aria-label={`${stock?'Marcar agotado':'Marcar disponible'}: ${p.name}`} onClick={()=>void onWrite({path:'/products/'+p.id+'/availability',method:'PATCH',body:{available:!stock,expectedVersion:p.version}})}>{stock?'Marcar agotado':'Marcar disponible'}</button>
            {admin&&<button disabled={disabled||editing!==undefined} aria-label={`${p.active===false?'Restaurar':'Archivar'}: ${p.name}`} onClick={()=>void onWrite({path:'/products/'+p.id,method:'PATCH',body:{active:p.active===false,expectedVersion:p.version}})}>{p.active===false?'Restaurar':'Archivar'}</button>}</div></td></tr>;
      })}</tbody></table>{!selected.length&&<p className="empty-state">No hay productos para estos filtros.</p>}</div>
    </section>
  </>;
}

function localDate(value?:string|null){if(!value)return '';const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
function ProductEditor({product,disabled,onClose,onSave}:{product:Product|null;disabled:boolean;onClose:()=>void;onSave:(body:unknown)=>Promise<boolean>}){
  const [key]=useState(()=>crypto.randomUUID());const [sku,setSku]=useState(product?.sku??'');const [name,setName]=useState(product?.name??'');
  const [category,setCategory]=useState<ProductCategory>(product?.category??'rolls');const [description,setDescription]=useState(product?.description??'');
  const [allergens,setAllergens]=useState(product?.allergens?.join(', ')??'');
  const [pieces,setPieces]=useState(product?.pieces?.toString()??'');const [price,setPrice]=useState(product?.priceClp.toString()??'');
  const [active,setActive]=useState(product?.active??true);const [stock,setStock]=useState(product?.stockAvailable??product?.available??true);
  const [promotion,setPromotion]=useState(product?.isPromotion??false);const [starts,setStarts]=useState(localDate(product?.promotionStartsAt));const [ends,setEnds]=useState(localDate(product?.promotionEndsAt));const [error,setError]=useState('');
  return <section className="panel catalog-editor"><div className="section-header"><div><h2>{product?'Editar producto o promoción':'Nuevo producto o promoción'}</h2><p>Indica la composición que debe preparar cocina. Cambiar la carta conserva los pedidos históricos.</p></div><button disabled={disabled} onClick={onClose}>Cerrar editor de catálogo</button></div>
    <form onSubmit={async e=>{e.preventDefault();setError('');let body;try{
      body={name,priceClp:Number(price),category,description,allergens:[...new Set(allergens.split(',').map(value=>value.trim()).filter(Boolean))],pieces:pieces?Number(pieces):null,active,isPromotion:promotion,promotionStartsAt:promotion&&starts?new Date(starts).toISOString():null,promotionEndsAt:promotion&&ends?new Date(ends).toISOString():null,
        ...(product?{expectedVersion:product.version}:{sku,available:stock,idempotencyKey:key})};
    }catch{setError('Revisa las fechas de vigencia.');return;}
    const parsed=(product?productUpdateSchema:productCreateSchema).safeParse(body);if(!parsed.success){setError(parsed.error.issues[0]?.message??'Revisa los campos del producto.');return;}
    if(!await onSave(parsed.data))setError('No se confirmó el guardado. Revisa el aviso del servidor y conserva los cambios para revisarlos.');
    }}><fieldset disabled={disabled}><div className="form-grid">
      <label>SKU del producto<input value={sku} disabled={!!product} onChange={e=>setSku(e.target.value)} maxLength={64} required/></label>
      <label>Nombre del producto<input value={name} onChange={e=>setName(e.target.value)} maxLength={200} placeholder="Ej. Promo clásica 30 piezas" required/></label>
      <label>Categoría del producto<select aria-label="Categoría del producto" value={category} onChange={e=>setCategory(e.target.value as ProductCategory)}>{Object.entries(categories).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label>Precio final CLP<input type="number" min={0} max={2147483647} step={1} value={price} onChange={e=>setPrice(e.target.value)} required/></label>
      <label>Piezas por unidad o promoción<input type="number" min={1} max={2000} step={1} value={pieces} onChange={e=>setPieces(e.target.value)} required={promotion}/></label>
    </div><label>Composición y descripción<textarea aria-label="Composición y descripción" rows={3} maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)} required={promotion} placeholder="Ej. 10 piezas de salmón, 10 de pollo furai y 10 vegetarianas"/></label>
      <label>Alérgenos declarados del producto<input aria-label="Alérgenos declarados del producto" value={allergens} onChange={e=>setAllergens(e.target.value)} maxLength={1600} placeholder="Ej. pescado, leche, gluten, soya, sésamo"/></label>
      <p className="catalog-help">Separar con comas. Revisar la receta completa, salsas y promociones con cocina. Una ficha vacía no significa que el producto esté libre de alérgenos.</p>
      <div className="catalog-options"><label><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/>Producto activo en la carta</label>
      <label><input type="checkbox" checked={promotion} onChange={e=>{setPromotion(e.target.checked);if(e.target.checked)setCategory('combos');}}/>Es una promoción a precio fijo</label>
      {!product&&<label><input type="checkbox" checked={stock} onChange={e=>setStock(e.target.checked)}/>Disponible en el local</label>}</div>
      {promotion&&<><p className="catalog-help">El precio indicado es el total de una promoción. La disponibilidad del combo se administra por separado; no calcula stock por ingrediente.</p><div className="form-grid">
        <label>Inicio de promoción<input type="datetime-local" value={starts} onChange={e=>setStarts(e.target.value)}/></label>
        <label>Término de promoción<input type="datetime-local" value={ends} onChange={e=>setEnds(e.target.value)}/></label></div><p className="catalog-help">Fechas opcionales, en la hora local de este PC. Fuera de vigencia no se ofrece ni se puede confirmar.</p></>}
      <div className="editor-footer"><p className="catalog-help">Los cambios afectan a pedidos nuevos. Los borradores pendientes deben revisarse si cambia su precio o composición.</p><button className="primary" type="submit">{product?'Guardar producto':'Crear producto'}</button></div>
    </fieldset>{error&&<p className="error-message" role="alert">{error}</p>}</form>
  </section>;
}
