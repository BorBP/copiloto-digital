import { useCallback, useEffect, useRef, useState } from 'react';
import { Api, ApiError, WriteQueue, type Write } from './api';
import type { Channel, Conversation, Message, Order, OutboundResponse, Settings, Snapshot, User } from './types';
import { age, channels, editable, kitchenStatuses, money, nextStatus, shortId, statuses } from './presentation';
import { OrderEditor } from './order-editor';

type View = 'atencion' | 'cocina' | 'catalogo';
const navigation: { id: View; title: string; mark: string }[] = [
  { id: 'atencion', title: 'Atención', mark: '01' }, { id: 'cocina', title: 'Cocina', mark: '02' }, { id: 'catalogo', title: 'Catálogo', mark: '03' },
];
const empty: Snapshot = { products: [], orders: [], conversations: [], settings: null };

export function Workspace({ api, user, expired, onUnauthorized, onLogout }: {
  api: Api; user: User; expired: boolean; onUnauthorized: () => void; onLogout: () => Promise<void>;
}) {
  const [view, setView] = useState<View>(user.role === 'cocina' ? 'cocina' : 'atencion');
  const [data, setData] = useState<Snapshot>(empty);
  const [connected, setConnected] = useState(false);
  const [updated, setUpdated] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<Order | null | undefined>();
  const [filter, setFilter] = useState<Channel | 'all'>('all');
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const queue = useRef(new WriteQueue());
  const reading = useRef<number | null>(null);
  const generation = useRef(0);
  const sessionError = useRef(onUnauthorized);
  sessionError.current = onUnauthorized;
  const attention = user.role !== 'cocina';
  const describe = (cause: unknown) => cause instanceof ApiError
    ? `${cause.message}${cause.status === 409 ? ' Actualiza y revisa los datos antes de volver a guardar; si estabas editando, cierra y abre el borrador para cargar su versión actual.' : ''}${cause.requestId ? ` Referencia: ${cause.requestId}` : ''}`
    : cause instanceof Error ? cause.message : 'No se pudo completar la operación.';

  const refresh = useCallback(async () => {
    const current = generation.current;
    if (reading.current === current) return;
    reading.current = current; setRefreshing(true);
    try {
      const [products, orders, conversations, settings] = await Promise.all([
        api.request<Snapshot['products']>('/products'), api.list<Order>('/orders'),
        attention ? api.list<Conversation>('/conversations') : Promise.resolve([]),
        attention ? api.request<Settings>('/settings/assistant') : Promise.resolve(null),
      ]);
      if (current !== generation.current) return;
      setData({ products, orders, conversations, settings }); setConnected(true);
      setUpdated(new Date().toLocaleTimeString('es-CL'));
    } catch (cause) {
      if (current !== generation.current) return;
      setConnected(false);
      if (cause instanceof ApiError && cause.status === 401) sessionError.current();
    } finally { if (reading.current === current) { reading.current = null; setRefreshing(false); } }
  }, [api, attention]);

  useEffect(() => {
    if (expired) return;
    void refresh();
    const interval = setInterval(() => { if (!queue.current.running) void refresh(); }, 5000);
    return () => { generation.current++; clearInterval(interval); };
  }, [refresh, expired]);

  async function write(request?: Write): Promise<boolean> {
    if (queue.current.running || expired) return false;
    generation.current++;
    setBusy(true); setError(''); setNotice('');
    const target = request ?? queue.current.pending;
    try {
      await queue.current.run(api, request);
      if (target && (target.path === '/orders' || /^\/orders\/[^/]+$/.test(target.path))) setEditing(undefined);
      setNotice('Cambio guardado por el servidor.');
      await refresh();
      return true;
    } catch (cause) {
      setError(describe(cause));
      if (cause instanceof ApiError && cause.status === 401) sessionError.current();
      if (cause instanceof ApiError && cause.status === 0) setConnected(false);
      if (cause instanceof ApiError && cause.status === 409) await refresh();
      return false;
    } finally { setBusy(false); }
  }

  const disabled = busy || !!queue.current.pending || !connected || expired;
  const pending = data.orders.filter(editable);
  const filteredOrders = pending.filter((order) => filter === 'all' || order.channel === filter);
  const filteredConversations = data.conversations.filter((item) => filter === 'all' || item.channel === filter);
  const transition = (order: Order) => {
    const status = nextStatus(order, user.role);
    if (status) void write({ path: `/orders/${order.id}/status`, method: 'PATCH', body: { status, expectedVersion: order.version, idempotencyKey: crypto.randomUUID() } });
  };
  const activeConversation = data.conversations.find((item) => item.id === conversation?.id) ?? conversation;

  return <div className="app-shell">
    <aside className="sidebar"><div className="brand"><span className="brand-icon" aria-hidden="true">C</span><span>Copiloto<span className="brand-subtitle">DIGITAL</span></span></div>
      <p className="sidebar-label">ESPACIO DE TRABAJO</p><nav aria-label="Navegación principal">{navigation.filter((item) => attention || item.id !== 'atencion').map((item) => <button key={item.id} className={`nav-item ${view === item.id ? 'active' : ''}`} aria-current={view === item.id ? 'page' : undefined} onClick={() => setView(item.id)}><span className="nav-mark" aria-hidden="true">{item.mark}</span>{item.title}</button>)}</nav>
      <div className="sidebar-footer"><strong>{user.displayName}</strong><span className="sidebar-footer-note">{user.role === 'admin' ? 'Administración' : user.role === 'cocina' ? 'Cocina' : 'Atención'}</span>
        <button className="logout" disabled={busy || !!queue.current.pending || editing !== undefined} onClick={async () => { setBusy(true); try { await onLogout(); } catch (cause) { setError(describe(cause)); setBusy(false); } }}>Cerrar sesión</button>
      </div>
    </aside>
    <main className="main-content"><header className="page-header"><div><p className="eyebrow">OPERACIÓN DEL LOCAL</p><h1>{navigation.find((item) => item.id === view)?.title}</h1><p className="page-intro">Cada pedido revisado. Cada paso a la vista.</p></div>
      <div className="connection"><span className={`badge ${connected ? 'badge-success' : 'badge-warning'}`} role="status">{connected ? 'Conectado' : 'Sin conexión · datos sin actualizar'}</span><span className="small-text">{updated ? `Última lectura ${updated}` : 'Esperando al servidor'}</span><button disabled={refreshing || busy} onClick={() => void refresh()}>{refreshing ? 'Actualizando…' : 'Actualizar'}</button></div></header>
      {error && <div className="error-message notification" role="alert">{error}</div>}
      {notice && <div className="success-message notification" role="status">{notice}</div>}
      {queue.current.pending && !busy && <div className="pending-notice" role="alert"><strong>Hay una operación sin resolver.</strong><p>No crees otro pedido. Reintenta la misma solicitud para comprobar el resultado. Si el servidor informa un conflicto, revisa los datos actualizados.</p><button className="primary" onClick={() => void write()}>Reintentar operación</button></div>}
      {!connected && <div className="demo-notice" role="status">Comprueba que la API y PostgreSQL estén activos. Conservamos lo que estabas escribiendo; los cambios requieren respuesta del servidor.</div>}

      {view === 'atencion' && <>
        <div className="summary-grid"><Summary value={String(pending.length)} label="Pedidos por revisar" /><Summary value={String(data.orders.filter((o) => ['confirmado', 'preparando'].includes(o.status)).length)} label="Pedidos en cocina" /><Summary value={String(data.conversations.filter((c) => c.mode === 'human').length)} label="Conversaciones en modo humano" /></div>
        <div className="toolbar"><label>Filtrar por canal<select value={filter} onChange={(e) => setFilter(e.target.value as Channel | 'all')}><option value="all">Todos los canales</option>{Object.entries(channels).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></label><button className="primary" disabled={disabled || editing !== undefined} onClick={() => { setEditing(null); setError(''); setNotice(''); }}>+ Nuevo pedido</button></div>
      </>}
      {editing !== undefined && <div hidden={view !== 'atencion'}><OrderEditor key={editing?.id ?? 'new'} order={editing} products={data.products} disabled={disabled}
        onClose={() => setEditing(undefined)} onSave={(body) => write({ path: editing ? `/orders/${editing.id}` : '/orders', method: editing ? 'PATCH' : 'POST', body })} /></div>}
      {view === 'atencion' && <>
        <section className="panel review-panel"><div className="section-header"><div><h2>Revisión de pedidos</h2><p>El total guardado se confirma con una acción del personal.</p></div><span className="muted-label">{filteredOrders.length} pendientes</span></div>
          <div className="review-grid">{filteredOrders.map((order) => <OrderCard key={order.id} order={order}>
            <div className="card-actions"><button disabled={disabled || editing !== undefined} onClick={() => setEditing(order)}>Editar borrador</button><button className="primary" disabled={disabled || editing !== undefined || order.items.some((item) => !data.products.find((p) => p.id === item.productId)?.available)} onClick={() => void write({ path: `/orders/${order.id}/confirm`, method: 'POST', body: { expectedVersion: order.version, idempotencyKey: crypto.randomUUID() } })}>Confirmar pedido · {money(order.totalClp)}</button></div>
            {order.items.some((item) => !data.products.find((p) => p.id === item.productId)?.available) && <p className="error-message">Contiene productos agotados. Edita el borrador antes de confirmar.</p>}
          </OrderCard>)}{!filteredOrders.length && <p className="empty-state">No hay pedidos pendientes en este canal.</p>}</div></section>
        <section className="panel"><div className="section-header"><div><h2>Bandeja de atención</h2><p>Los mensajes se muestran cuando un canal o simulador los registra en la API.</p></div></div>
          <div className="conversation-list">{filteredConversations.map((item) => <article key={item.id} className="conversation"><div className="conversation-body"><div className="conversation-title"><h3>{item.externalCustomerId}</h3><span className="channel-label">{channels[item.channel]}</span><span className="badge badge-warning">{item.mode === 'human' ? 'Atención humana' : 'Modo automático'}</span></div><p>Actualizada hace {age(item.updatedAt)}</p></div><button aria-expanded={conversation?.id === item.id} onClick={() => setConversation(item)}>Ver mensajes</button></article>)}{!filteredConversations.length && <p className="empty-state">No hay conversaciones en este canal.</p>}</div>
        </section>
        {activeConversation && <ConversationPanel api={api} conversation={activeConversation} disabled={disabled} onClose={() => setConversation(null)} onWrite={write} onUnauthorized={onUnauthorized} />}
      </>}

      {view === 'cocina' && <section aria-labelledby="kitchen-title"><div className="section-header"><div><h2 id="kitchen-title">Tablero de pedidos</h2><p>Solo pedidos confirmados. Los borradores permanecen en atención.</p></div></div>
        <div className="kitchen-grid">{kitchenStatuses.map((status) => {
          const orders = data.orders.filter((o) => o.status === status).sort((a, b) => (a.confirmedAt ?? a.createdAt).localeCompare(b.confirmedAt ?? b.createdAt));
          return <section className="kitchen-column" key={status} aria-label={statuses[status]}><div className="column-heading"><h3>{statuses[status]}</h3><span className="count">{orders.length}</span></div>
            {orders.map((order) => <OrderCard key={order.id} order={order}>{nextStatus(order, user.role) && <button className="primary" disabled={disabled} onClick={() => transition(order)}>{order.status === 'confirmado' ? 'Iniciar preparación' : order.status === 'preparando' ? 'Marcar listo' : 'Marcar entregado'}</button>}</OrderCard>)}
            {!orders.length && <p className="empty-state">Sin pedidos</p>}
          </section>;
        })}</div>
      </section>}

      {view === 'catalogo' && <><section className="panel"><div className="section-header"><div><h2>Productos del local</h2><p>La disponibilidad se guarda para todo el equipo.</p></div><span className="muted-label">{data.products.length} productos</span></div><div className="table-container"><table><caption className="visually-hidden">Catálogo y disponibilidad actual</caption><thead><tr><th>Producto</th><th>Precio</th><th>Disponibilidad</th><th>Acción</th></tr></thead><tbody>{data.products.map((product) => <tr key={product.id}><td><strong>{product.name}</strong><span className="product-id">{product.sku}</span></td><td>{money(product.priceClp)}</td><td><span className={`badge ${product.available ? 'badge-success' : 'badge-neutral'}`}>{product.available ? 'Disponible' : 'Agotado'}</span></td><td><button disabled={disabled} aria-label={`${product.available ? 'Marcar agotado' : 'Marcar disponible'}: ${product.name}`} onClick={() => void write({ path: `/products/${product.id}/availability`, method: 'PATCH', body: { available: !product.available, expectedVersion: product.version } })}>{product.available ? 'Marcar agotado' : 'Marcar disponible'}</button></td></tr>)}</tbody></table>{!data.products.length && <p className="empty-state">El catálogo está vacío.</p>}</div></section>
        {data.settings && attention && <section className="panel assistant-panel"><div className="section-header"><div><h2>Asistente</h2><p>{data.settings.assistantPaused ? 'Pausa global activada' : 'Pausa global desactivada'} · {data.settings.estimatedMinutes === null ? 'Sin tiempo de entrega estimado' : `Estimación global: ${data.settings.estimatedMinutes} min`}</p><p>Estos controles guardan el modo de operación. El envío a canales depende de la integración correspondiente.</p></div><button disabled={disabled} onClick={() => void write({ path: '/settings/assistant', method: 'PATCH', body: { assistantPaused: !data.settings!.assistantPaused, expectedVersion: data.settings!.version } })}>{data.settings.assistantPaused ? 'Reactivar asistente' : 'Pausar asistente'}</button></div></section>}
      </>}
    </main>
  </div>;
}

function Summary({ value, label }: { value: string; label: string }) {
  return <div className="summary-card"><strong>{value}</strong><span>{label}</span></div>;
}

function OrderCard({ order, children }: { order: Order; children?: React.ReactNode }) {
  return <article className="order-card"><div className="order-top"><strong title={order.id}>#{shortId(order.id)}</strong><span className="small-text">Hace {age(order.confirmedAt ?? order.createdAt)}</span></div>
    <div className="conversation-title"><span className="channel-label">{channels[order.channel]}</span><span className="badge badge-neutral">{statuses[order.status]}</span></div>
    {order.externalOrderId && <p>Referencia: {order.externalOrderId}</p>}
    <ul className="order-lines">{order.items.map((item, index) => <li key={index}><strong>{item.quantity} × {item.productName}</strong><span>{money(item.unitPriceClp * item.quantity)}</span>{item.notes && <p className="order-note">{item.notes}</p>}</li>)}</ul>
    <p className="order-note"><strong>{order.deliveryMode === 'retiro' ? 'Retiro en local' : 'Delivery'}</strong>{order.deliveryAddress && ` · ${order.deliveryAddress}`}</p>
    {order.notes && <p className="order-note">{order.notes}</p>}
    <p className="order-total">Total guardado <strong>{money(order.totalClp)}</strong></p>
    {order.estimatedMinutes !== null && <p>Estimación informada: {order.estimatedMinutes} min</p>}
    {children}
  </article>;
}

function ConversationPanel({ api, conversation, disabled, onClose, onWrite, onUnauthorized }: {
  api: Api; conversation: Conversation; disabled: boolean; onClose: () => void;
  onWrite: (request: Write) => Promise<boolean>; onUnauthorized: () => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [outbound, setOutbound] = useState<OutboundResponse[]>([]);
  const [error, setError] = useState('');
  const [copyError, setCopyError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const reload = useRef<() => Promise<void>>(async () => {});
  const unauthorized = useRef(onUnauthorized); unauthorized.current = onUnauthorized;
  useEffect(() => {
    let active = true;
    let loading = false;
    setMessages([]); setOutbound([]); setError(''); setCopyError(''); setCopyNotice('');
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const [result, responses] = await Promise.all([
          api.list<Message>(`/conversations/${conversation.id}/messages`),
          api.request<OutboundResponse[]>(`/conversations/${conversation.id}/outbound`),
        ]);
        if (active) { setMessages(result.reverse()); setOutbound(responses); setError(''); }
      }
      catch (cause) { if (active) { setError('No se pudieron actualizar los mensajes y las respuestas preparadas.'); if (cause instanceof ApiError && cause.status === 401) unauthorized.current(); } }
      finally { loading = false; }
    };
    reload.current = load;
    void load(); const interval = setInterval(() => void load(), 5000);
    return () => { active = false; clearInterval(interval); };
  }, [api, conversation.id]);

  async function copyResponse(response: OutboundResponse) {
    setCopyError(''); setCopyNotice('');
    try {
      await navigator.clipboard.writeText(response.body);
      setCopyNotice('Respuesta copiada. Debes enviarla por el canal correspondiente; copiar no realiza un envío.');
    } catch { setCopyError('No se pudo copiar la respuesta. Selecciona y copia el texto manualmente.'); }
  }

  async function dispatch(response: OutboundResponse) {
    const saved = await onWrite({ path: `/channels/outbound/${response.id}/dispatch`, method: 'POST', body: {} });
    if (saved) await reload.current();
  }

  const outboundLabel = (response: OutboundResponse) => {
    if (response.status === 'suggested') return 'Sugerencia · no enviada';
    if (response.status === 'uncertain') return 'Resultado incierto · revisa el proveedor';
    if (response.status === 'sending') return 'Envío en curso · revisa el proveedor antes de repetir';
    if (response.status === 'cancelled') return 'Respuesta cancelada';
    if (response.mode === 'simulated') return response.status === 'simulated'
      ? 'Simulación completada · sin envío al proveedor' : 'Simulación · sin envío al proveedor';
    if (response.status === 'failed') return 'Falló el intento de respuesta';
    if (response.status === 'sent') return 'Envío registrado por el proveedor';
    return 'Respuesta pendiente';
  };
  return <section className="panel message-panel"><div className="section-header"><div><h2>Mensajes · {conversation.externalCustomerId}</h2><p>{channels[conversation.channel]} · {conversation.mode === 'human' ? 'Atención humana' : 'Modo automático'}</p></div><div className="card-actions"><button disabled={disabled} onClick={() => void onWrite({ path: `/conversations/${conversation.id}/${conversation.mode === 'human' ? 'resume' : 'takeover'}`, method: 'POST', body: undefined })}>{conversation.mode === 'human' ? 'Reactivar conversación' : 'Tomar conversación'}</button><button onClick={onClose}>Cerrar mensajes</button></div></div>
    {error && <p className="error-message" role="alert">{error}</p>}<div className="messages">{messages.map((message) => <article className={`message ${message.direction}`} key={message.id}><span className="small-text">{message.direction === 'inbound' ? 'Cliente' : 'Registro de salida'} · {new Date(message.receivedAt).toLocaleString('es-CL')}</span><p>{message.body}</p></article>)}{!messages.length && <p className="empty-state">No hay mensajes para mostrar.</p>}</div>
    <div className="section-header"><div><h3>Respuestas preparadas</h3><p>El estado de una respuesta es independiente del estado del pedido.</p></div></div>
    {copyError && <p className="error-message" role="alert">{copyError}</p>}
    {copyNotice && <p className="success-message" role="status">{copyNotice}</p>}
    <div className="messages">{outbound.map((response) => <article className="message outbound" key={response.id}>
      <span className={`badge ${response.status === 'suggested' || response.status === 'uncertain' || response.status === 'failed' ? 'badge-warning' : 'badge-neutral'}`}>{outboundLabel(response)}</span>
      <p>{response.body}</p>
      <span className="small-text">{channels[response.channel]} · {new Date(response.createdAt).toLocaleString('es-CL')} · Intentos: {response.attempts}</span>
      {response.providerStatus && <p className="small-text">Estado informado por el proveedor: {response.providerStatus === 'delivered' ? 'entregado' : response.providerStatus === 'read' ? 'leído' : response.providerStatus === 'failed' ? 'fallido' : 'enviado'}</p>}
      {response.lastError && <p className="error-message">Detalle: {response.lastError}</p>}
      {(response.status === 'uncertain' || response.status === 'sending') && <p>Comprueba el resultado en el proveedor antes de intentar otra respuesta.</p>}
      <div className="card-actions">
        {response.status === 'suggested' && <button type="button" onClick={() => void copyResponse(response)}>Copiar respuesta</button>}
        {((response.mode === 'simulated' && response.status === 'pending') || (response.mode !== 'manual' && response.status === 'failed')) &&
          <button className="primary" type="button" disabled={disabled} onClick={() => void dispatch(response)}>{response.status === 'failed' ? 'Reintentar respuesta' : 'Ejecutar simulación'}</button>}
      </div>
    </article>)}{!outbound.length && <p className="empty-state">No hay respuestas preparadas para esta conversación.</p>}</div>
  </section>;
}
