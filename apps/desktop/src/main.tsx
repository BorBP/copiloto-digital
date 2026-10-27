import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type View = 'atencion' | 'cocina' | 'catalogo';
type KitchenStatus = 'Confirmado' | 'En preparación' | 'Listo';

const navigation: { id: View; title: string; mark: string }[] = [
  { id: 'atencion', title: 'Atención', mark: '01' },
  { id: 'cocina', title: 'Cocina', mark: '02' },
  { id: 'catalogo', title: 'Catálogo', mark: '03' },
];

const exampleConversations = [
  { id: 'DEM-001', channel: 'WhatsApp', customer: 'Cliente de ejemplo 1', text: 'Hola, ¿tienen handroll de pollo?', time: 'Hace 2 min', state: 'Por revisar' },
  { id: 'DEM-002', channel: 'PedidosYa', customer: 'Cliente de ejemplo 2', text: 'Pedido de ejemplo: 2 completos, sin tomate.', time: 'Hace 5 min', state: 'Revisión humana' },
  { id: 'DEM-003', channel: 'Uber Eats', customer: 'Cliente de ejemplo 3', text: 'Pedido de ejemplo: 1 hamburguesa y bebida.', time: 'Hace 8 min', state: 'Por revisar' },
];

const exampleOrders: { id: string; channel: string; status: KitchenStatus; items: string; note: string }[] = [
  { id: 'DEM-101', channel: 'WhatsApp', status: 'Confirmado', items: '2 × Handroll de pollo', note: 'Retiro en local. Ejemplo de pedido revisado.' },
  { id: 'DEM-102', channel: 'PedidosYa', status: 'En preparación', items: '2 × Completo italiano', note: 'Sin tomate. Revisar observaciones.' },
  { id: 'DEM-103', channel: 'Uber Eats', status: 'Listo', items: '1 × Hamburguesa · 1 × Bebida', note: 'Ejemplo de pedido listo para entrega.' },
];

const exampleProducts = [
  { id: 'P01', name: 'Handroll de pollo', category: 'Sushi', price: 3500, available: true },
  { id: 'P02', name: 'Completo italiano', category: 'Comida rápida', price: 2500, available: true },
  { id: 'P03', name: 'Hamburguesa de la casa', category: 'Comida rápida', price: 5900, available: true },
  { id: 'P04', name: 'Papas fritas', category: 'Acompañamientos', price: 2900, available: false },
  { id: 'P05', name: 'Bebida individual', category: 'Bebidas', price: 1500, available: true },
];

const formatPrice = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' });

function App() {
  const [view, setView] = useState<View>('atencion');
  const activeView = navigation.find((item) => item.id === view);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setView('atencion'); }}>
          <span className="brand-icon" aria-hidden="true">C</span>
          <span>Copiloto<span className="brand-subtitle">DIGITAL</span></span>
        </a>
        <p className="sidebar-label">ESPACIO DE TRABAJO</p>
        <nav aria-label="Navegación principal">
          {navigation.map((item) => (
            <button key={item.id} className={`nav-item ${view === item.id ? 'active' : ''}`} aria-current={view === item.id ? 'page' : undefined} onClick={() => setView(item.id)}>
              <span className="nav-mark" aria-hidden="true">{item.mark}</span>{item.title}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer"><span className="status-dot" />Base del proyecto<span className="sidebar-footer-note">Versión inicial · 0.1.0</span></div>
      </aside>

      <main className="main-content">
        <header className="page-header">
          <div><p className="eyebrow">LOCAL DE DEMOSTRACIÓN</p><h1>{activeView?.title}</h1><p className="page-intro">Atención y cocina con la información a la vista.</p></div>
          <span className="demo-label">Datos de ejemplo</span>
        </header>
        <div className="demo-notice" role="status"><strong>Vista de demostración.</strong> Los canales aún no están conectados. Los mensajes, pedidos y precios que ves son ficticios.</div>

        {view === 'atencion' && <>
          <div className="summary-grid">
            <Summary value="3" label="Conversaciones de ejemplo" />
            <Summary value="2" label="Pendientes de revisión" />
            <Summary value="0" label="Canales conectados" />
          </div>
          <section className="panel" aria-labelledby="inbox-heading">
            <div className="section-header"><div><h2 id="inbox-heading">Bandeja de atención</h2><p>La confirmación del pedido corresponde al personal.</p></div><span className="muted-label">3 ejemplos</span></div>
            <div className="conversation-list">{exampleConversations.map((item) => (
              <article key={item.id} className="conversation">
                <span className="customer-avatar" aria-hidden="true">{item.customer.slice(-1)}</span>
                <div className="conversation-body"><div className="conversation-title"><h3>{item.customer}</h3><span className="channel-label">{item.channel}</span></div><p>{item.text}</p><span className="small-text">{item.id} · {item.time}</span></div>
                <span className="badge badge-warning">{item.state}</span>
              </article>
            ))}</div>
          </section>
        </>}

        {view === 'cocina' && <section aria-labelledby="kitchen-heading">
          <div className="section-header"><div><h2 id="kitchen-heading">Tablero de pedidos</h2><p>Ejemplo del recorrido de una comanda confirmada.</p></div></div>
          <div className="kitchen-grid">{(['Confirmado', 'En preparación', 'Listo'] satisfies KitchenStatus[]).map((status) => (
            <section className="kitchen-column" key={status} aria-label={status}><div className="column-heading"><h3>{status}</h3><span className="count">1</span></div>
              {exampleOrders.filter((order) => order.status === status).map((order) => <article className="order-card" key={order.id}><div className="order-top"><strong>{order.id}</strong><span className="small-text">Ejemplo</span></div><span className="channel-label">{order.channel}</span><h4>{order.items}</h4><p>{order.note}</p></article>)}
            </section>
          ))}</div>
        </section>}

        {view === 'catalogo' && <section className="panel" aria-labelledby="catalog-heading">
          <div className="section-header"><div><h2 id="catalog-heading">Productos del local</h2><p>Precios y disponibilidad de muestra; edición pendiente de conectar.</p></div><span className="muted-label">5 productos</span></div>
          <div className="table-container"><table><caption className="visually-hidden">Catálogo de productos ficticios</caption><thead><tr><th>Producto</th><th>Categoría</th><th>Precio de ejemplo</th><th>Disponibilidad</th></tr></thead><tbody>{exampleProducts.map((product) => <tr key={product.id}><td><strong>{product.name}</strong><span className="product-id">{product.id}</span></td><td>{product.category}</td><td>{formatPrice.format(product.price)}</td><td><span className={`badge ${product.available ? 'badge-success' : 'badge-neutral'}`}>{product.available ? 'Disponible' : 'Agotado'}</span></td></tr>)}</tbody></table></div>
        </section>}
      </main>
    </div>
  );
}

function Summary({ value, label }: { value: string; label: string }) {
  return <div className="summary-card"><strong>{value}</strong><span>{label}</span></div>;
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Falta el contenedor principal de la aplicación.');
createRoot(rootElement).render(<StrictMode><App /></StrictMode>);
