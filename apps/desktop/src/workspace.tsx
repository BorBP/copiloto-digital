import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Api, ApiError, WriteQueue, type Write } from './api';
import { pendingStore } from './recovery';
import type {
  Channel,
  ChannelEvent,
  Conversation,
  MarketplaceCommand,
  MarketplaceEvent,
  MarketplaceOrder,
  Message,
  Order,
  OrderHistory,
  OutboundResponse,
  Settings,
  Snapshot,
  User,
} from './types';
import {
  age,
  canCloseOrder,
  channels,
  editable,
  kitchenStatuses,
  money,
  nextStatus,
  providerMoney,
  shortId,
  statuses,
} from './presentation';
import { demoMode } from './demo';
import { DemoPanel } from './demo-view';
import { OrderEditor } from './order-editor';
import { MetricsPanel } from './metrics-panel';

type View = 'atencion' | 'cocina' | 'catalogo' | 'metricas';
const navigation: { id: View; title: string; mark: string }[] = [
  { id: 'atencion', title: 'Atención', mark: '01' },
  { id: 'cocina', title: 'Cocina', mark: '02' },
  { id: 'catalogo', title: 'Catálogo', mark: '03' },
  { id: 'metricas', title: 'Métricas', mark: '04' },
];
const empty: Snapshot = {
  products: [],
  orders: [],
  conversations: [],
  settings: null,
  channelEvents: [],
};

export function Workspace({
  api,
  user,
  expired,
  onUnauthorized,
  onLogout,
}: {
  api: Api;
  user: User;
  expired: boolean;
  onUnauthorized: () => void;
  onLogout: () => Promise<void>;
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
  const [journalQueue] = useState(() => {
    try {
      return new WriteQueue(pendingStore(window.localStorage, api.base, user.id));
    } catch {
      return new WriteQueue({
        load() {
          throw new Error('Local recovery unavailable');
        },
        save() {
          throw new Error('Local recovery unavailable');
        },
        clear() {},
      });
    }
  });
  const queue = useRef(journalQueue);
  const [closingOrder, setClosingOrder] = useState<{
    order: Order;
    target: 'rechazado' | 'cancelado';
  } | null>(null);
  const [historyOrder, setHistoryOrder] = useState<Order | null>(null);
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [marketplaceDirty, setMarketplaceDirty] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const replyDirty = Object.values(replyDrafts).some((value) => value.length > 0);
  const reading = useRef<number | null>(null);
  const generation = useRef(0);
  const sessionError = useRef(onUnauthorized);
  sessionError.current = onUnauthorized;
  const attention = user.role !== 'cocina';
  const describe = (cause: unknown) =>
    cause instanceof ApiError
      ? `${cause.message}${cause.status === 409 ? ' Actualiza y revisa los datos antes de volver a guardar; si estabas editando, cierra y abre el borrador para cargar su versión actual.' : ''}${cause.requestId ? ` Referencia: ${cause.requestId}` : ''}`
      : cause instanceof Error
        ? cause.message
        : 'No se pudo completar la operación.';

  const refresh = useCallback(async () => {
    const current = generation.current;
    if (reading.current === current) return;
    reading.current = current;
    setRefreshing(true);
    try {
      const [products, orders, conversations, settings, channelEvents] = await Promise.all([
        api.request<Snapshot['products']>('/products'),
        api.list<Order>('/orders'),
        attention ? api.list<Conversation>('/conversations') : Promise.resolve([]),
        attention ? api.request<Settings>('/settings/assistant') : Promise.resolve(null),
        attention ? api.list<ChannelEvent>('/channels/events') : Promise.resolve([]),
      ]);
      if (current !== generation.current) return;
      setData({ products, orders, conversations, settings, channelEvents });
      setConnected(true);
      setUpdated(new Date().toLocaleTimeString('es-CL'));
    } catch (cause) {
      if (current !== generation.current) return;
      setConnected(false);
      if (cause instanceof ApiError && cause.status === 401) sessionError.current();
    } finally {
      if (reading.current === current) {
        reading.current = null;
        setRefreshing(false);
      }
    }
  }, [api, attention]);

  useEffect(() => {
    if (expired) return;
    void refresh();
    const interval = setInterval(() => {
      if (!queue.current.running) void refresh();
    }, 5000);
    return () => {
      generation.current++;
      clearInterval(interval);
    };
  }, [refresh, expired]);

  useEffect(() => {
    const state = {
      dirty: editing !== undefined || closingOrder !== null || marketplaceDirty || replyDirty,
      pending: !!queue.current.pending,
      running: busy,
    };
    window.copiloto?.setCloseState(state);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!state.dirty && !state.pending && !state.running) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.copiloto?.setCloseState({ dirty: false, pending: false, running: false });
    };
  }, [busy, editing, closingOrder, marketplaceDirty, replyDirty]);

  async function write(request?: Write, onSaved?: (result: unknown) => void): Promise<boolean> {
    if (queue.current.running || expired) return false;
    generation.current++;
    setBusy(true);
    setError('');
    setNotice('');
    window.copiloto?.setCloseState({
      dirty: editing !== undefined || closingOrder !== null || marketplaceDirty || replyDirty,
      pending: true,
      running: true,
    });
    const target = request ?? queue.current.pending;
    try {
      const result = await queue.current.run(api, request);
      onSaved?.(result);
      if (target && (target.path === '/orders' || /^\/orders\/[^/]+$/.test(target.path)))
        setEditing(undefined);
      const replyTarget = target?.path.match(/^\/conversations\/([^/]+)\/reply-simulated$/);
      if (replyTarget)
        setReplyDrafts((current) => {
          const next = { ...current };
          if (next[replyTarget[1]!] === (target!.body as { body: string }).body)
            delete next[replyTarget[1]!];
          return next;
        });
      setNotice('Cambio guardado por el servidor.');
      await refresh();
      return true;
    } catch (cause) {
      setError(describe(cause));
      if (cause instanceof ApiError && cause.status === 401) sessionError.current();
      if (cause instanceof ApiError && cause.status === 0) setConnected(false);
      if (cause instanceof ApiError && cause.status === 409) await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }

  const disabled =
    busy || !!queue.current.pending || !!queue.current.recoveryError || !connected || expired;
  const pending = data.orders.filter(editable);
  const filteredOrders = pending.filter((order) => filter === 'all' || order.channel === filter);
  const filteredConversations = data.conversations.filter(
    (item) => filter === 'all' || item.channel === filter,
  );
  const failedEvents = data.channelEvents.filter(
    (event) =>
      ['failed', 'human_required'].includes(event.status) &&
      (filter === 'all' || event.channel === filter),
  );
  const transition = (order: Order) => {
    const status = nextStatus(order, user.role);
    if (status)
      void write({
        path: `/orders/${order.id}/status`,
        method: 'PATCH',
        body: { status, expectedVersion: order.version, idempotencyKey: crypto.randomUUID() },
      });
  };
  const activeConversation =
    data.conversations.find((item) => item.id === conversation?.id) ?? conversation;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true">
            C
          </span>
          <span>
            Copiloto<span className="brand-subtitle">DIGITAL</span>
          </span>
        </div>
        <p className="sidebar-label">ESPACIO DE TRABAJO</p>
        <nav aria-label="Navegación principal">
          {navigation
            .filter((item) => attention || !['atencion', 'metricas'].includes(item.id))
            .map((item) => (
              <button
                key={item.id}
                className={`nav-item ${view === item.id ? 'active' : ''}`}
                aria-current={view === item.id ? 'page' : undefined}
                onClick={() => setView(item.id)}
              >
                <span className="nav-mark" aria-hidden="true">
                  {item.mark}
                </span>
                {item.title}
              </button>
            ))}
        </nav>
        <div className="sidebar-footer">
          <strong>{user.displayName}</strong>
          <span className="sidebar-footer-note">
            {user.role === 'admin'
              ? 'Administración'
              : user.role === 'cocina'
                ? 'Cocina'
                : 'Atención'}
          </span>
          <button
            className="logout"
            disabled={
              busy ||
              !!queue.current.pending ||
              editing !== undefined ||
              marketplaceDirty ||
              replyDirty
            }
            onClick={async () => {
              setBusy(true);
              try {
                await onLogout();
              } catch (cause) {
                setError(describe(cause));
                setBusy(false);
              }
            }}
          >
            Cerrar sesión
          </button>
        </div>
      </aside>
      <main className="main-content" tabIndex={0} aria-label="Contenido de Copiloto Digital">
        <header className="page-header">
          <div>
            <p className="eyebrow">OPERACIÓN DEL LOCAL</p>
            <h1>{navigation.find((item) => item.id === view)?.title}</h1>
            <p className="page-intro">Cada pedido revisado. Cada paso a la vista.</p>
          </div>
          <div className="connection">
            <span
              className={`badge ${connected ? 'badge-success' : 'badge-warning'}`}
              role="status"
            >
              {connected ? 'Conectado' : 'Sin conexión · datos sin actualizar'}
            </span>
            <span className="small-text">
              {updated ? `Última lectura ${updated}` : 'Esperando al servidor'}
            </span>
            <button disabled={refreshing || busy} onClick={() => void refresh()}>
              {refreshing ? 'Actualizando…' : 'Actualizar'}
            </button>
          </div>
        </header>
        {error && (
          <div className="error-message notification" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="success-message notification" role="status">
            {notice}
          </div>
        )}
        {queue.current.recoveryError && (
          <div className="pending-notice" role="alert">
            {queue.current.recoveryError}
          </div>
        )}
        {queue.current.pending && !busy && (
          <div className="pending-notice" role="alert">
            <strong>Hay una operación sin resolver.</strong>
            <p>
              La solicitud se conserva para este usuario y servidor, incluso si reinicias la
              aplicación. No crees otro pedido. Reintenta la misma solicitud para comprobar el
              resultado; revisa cualquier conflicto.
            </p>
            <button className="primary" disabled={expired} onClick={() => void write()}>
              Reintentar operación
            </button>
          </div>
        )}
        {!connected && (
          <div className="demo-notice" role="status">
            Comprueba que la API y PostgreSQL estén activos. Conservamos lo que estabas escribiendo;
            los cambios requieren respuesta del servidor.
          </div>
        )}

        {view === 'atencion' && (
          <>
            {demoMode && (
              <DemoPanel api={api} products={data.products} disabled={disabled} onDone={refresh} />
            )}
            <div className="summary-grid">
              <Summary value={String(pending.length)} label="Pedidos por revisar" />
              <Summary
                value={String(
                  data.orders.filter((o) => ['confirmado', 'preparando'].includes(o.status)).length,
                )}
                label="Pedidos en cocina"
              />
              <Summary
                value={String(data.conversations.filter((c) => c.mode === 'human').length)}
                label="Conversaciones en modo humano"
              />
            </div>
            <div className="toolbar">
              <label>
                Filtrar por canal
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value as Channel | 'all')}
                >
                  <option value="all">Todos los canales</option>
                  {Object.entries(channels).map(([id, title]) => (
                    <option key={id} value={id}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="primary"
                disabled={disabled || editing !== undefined}
                onClick={() => {
                  setEditing(null);
                  setError('');
                  setNotice('');
                }}
              >
                + Nuevo pedido
              </button>
            </div>
          </>
        )}
        {editing !== undefined && (
          <div hidden={view !== 'atencion'}>
            <OrderEditor
              key={editing?.id ?? 'new'}
              order={editing}
              products={data.products}
              conversations={data.conversations}
              disabled={disabled}
              onClose={() => setEditing(undefined)}
              onSave={(body) =>
                write({
                  path: editing ? `/orders/${editing.id}` : '/orders',
                  method: editing ? 'PATCH' : 'POST',
                  body,
                })
              }
            />
          </div>
        )}
        {view === 'atencion' && (
          <>
            <MarketplacePanel
              api={api}
              admin={user.role === 'admin'}
              disabled={disabled}
              pendingWrite={queue.current.pending}
              retryDisabled={busy || expired || !!queue.current.recoveryError}
              filter={filter}
              onWrite={write}
              onUnauthorized={onUnauthorized}
              onDirtyChange={setMarketplaceDirty}
            />
            <section className="panel review-panel">
              <div className="section-header">
                <div>
                  <h2>Revisión de pedidos</h2>
                  <p>El total guardado se confirma con una acción del personal.</p>
                </div>
                <span className="muted-label">{filteredOrders.length} pendientes</span>
              </div>
              <div className="review-grid">
                {filteredOrders.map((order) => (
                  <OrderCard key={order.id} order={order}>
                    {order.marketplace && (
                      <label className="review-acknowledgement">
                        <input
                          type="checkbox"
                          checked={!!reviewed[`${order.id}:${order.version}`]}
                          onChange={(event) =>
                            setReviewed((value) => ({
                              ...value,
                              [`${order.id}:${order.version}`]: event.target.checked,
                            }))
                          }
                        />{' '}
                        Revisé los productos y el importe original de la plataforma
                      </label>
                    )}
                    <div className="card-actions">
                      <button
                        disabled={disabled || editing !== undefined}
                        onClick={() => setEditing(order)}
                      >
                        Editar borrador
                      </button>
                      <button
                        className="primary"
                        disabled={
                          disabled ||
                          editing !== undefined ||
                          (!!order.marketplace &&
                            (!reviewed[`${order.id}:${order.version}`] ||
                              order.marketplace.acceptanceStatus !== 'accepted')) ||
                          order.items.some(
                            (item) =>
                              !data.products.find((p) => p.id === item.productId)?.available,
                          )
                        }
                        onClick={() =>
                          void write({
                            path: `/orders/${order.id}/confirm`,
                            method: 'POST',
                            body: {
                              expectedVersion: order.version,
                              idempotencyKey: crypto.randomUUID(),
                              ...(order.marketplace ? { externalReviewAcknowledged: true } : {}),
                            },
                          })
                        }
                      >
                        Confirmar pedido · {money(order.totalClp)}
                      </button>
                      <button
                        disabled={disabled || editing !== undefined}
                        onClick={() => setClosingOrder({ order, target: 'rechazado' })}
                      >
                        Rechazar pedido
                      </button>
                      <button
                        disabled={disabled || editing !== undefined}
                        onClick={() => setClosingOrder({ order, target: 'cancelado' })}
                      >
                        Cancelar pedido
                      </button>
                      <button onClick={() => setHistoryOrder(order)}>Ver historial</button>
                    </div>
                    {order.items.some(
                      (item) => !data.products.find((p) => p.id === item.productId)?.available,
                    ) && (
                      <p className="error-message">
                        Contiene productos agotados. Edita el borrador antes de confirmar.
                      </p>
                    )}
                  </OrderCard>
                ))}
                {!filteredOrders.length && (
                  <p className="empty-state">No hay pedidos pendientes en este canal.</p>
                )}
              </div>
            </section>
            <section className="panel inbox-alerts">
              <div className="section-header">
                <div>
                  <h2>Entradas que requieren revisión</h2>
                  <p>Los mensajes permanecen guardados aunque falle su procesamiento.</p>
                </div>
                <span className="count">{failedEvents.length}</span>
              </div>
              {failedEvents.map((event) => (
                <article className="conversation" key={event.id}>
                  <div className="conversation-body">
                    <h3>
                      {channels[event.channel]} ·{' '}
                      {event.status === 'failed' ? 'Procesamiento fallido' : 'Revisión humana'}
                    </h3>
                    <p>
                      {event.reason || 'Revisa la conversación.'} · Intentos: {event.attempts}
                    </p>
                  </div>
                  <div className="card-actions">
                    <button
                      onClick={() =>
                        setConversation(
                          data.conversations.find(
                            (conversation) => conversation.id === event.conversationId,
                          ) ?? null,
                        )
                      }
                    >
                      Ver conversación
                    </button>
                    {event.status === 'failed' && (
                      <button
                        disabled={disabled}
                        onClick={() =>
                          void write({
                            path: `/channels/events/${event.id}/retry`,
                            method: 'POST',
                            body: {},
                          })
                        }
                      >
                        Derivar a revisión
                      </button>
                    )}
                  </div>
                </article>
              ))}
              {!failedEvents.length && (
                <p className="empty-state">
                  No hay entradas con fallos o revisión humana en este canal.
                </p>
              )}
            </section>
            <section className="panel">
              <div className="section-header">
                <div>
                  <h2>Bandeja de atención</h2>
                  <p>
                    Los mensajes se muestran cuando un canal o simulador los registra en la API.
                  </p>
                </div>
              </div>
              <div className="conversation-list">
                {filteredConversations.map((item) => (
                  <article key={item.id} className="conversation">
                    <div className="conversation-body">
                      <div className="conversation-title">
                        <h3>{item.externalCustomerId}</h3>
                        <span className="channel-label">{channels[item.channel]}</span>
                        <span className="badge badge-warning">
                          {item.mode === 'human' ? 'Atención humana' : 'Modo automático'}
                        </span>
                      </div>
                      <p>Actualizada hace {age(item.updatedAt)}</p>
                    </div>
                    <button
                      aria-expanded={conversation?.id === item.id}
                      aria-controls={`conversation-messages-${item.id}`}
                      onClick={() => setConversation(item)}
                    >
                      Ver mensajes
                    </button>
                  </article>
                ))}
                {!filteredConversations.length && (
                  <p className="empty-state">No hay conversaciones en este canal.</p>
                )}
              </div>
            </section>
            {activeConversation && (
              <ConversationPanel
                key={activeConversation.id}
                api={api}
                conversation={activeConversation}
                disabled={disabled}
                onClose={() => setConversation(null)}
                onWrite={write}
                onUnauthorized={onUnauthorized}
                replyDraft={replyDrafts[activeConversation.id] ?? ''}
                onReplyDraft={(value) =>
                  setReplyDrafts((current) => ({ ...current, [activeConversation.id]: value }))
                }
              />
            )}
          </>
        )}

        {view === 'cocina' && (
          <section aria-labelledby="kitchen-title">
            <div className="section-header">
              <div>
                <h2 id="kitchen-title">Tablero de pedidos</h2>
                <p>Solo pedidos confirmados. Los borradores permanecen en atención.</p>
              </div>
            </div>
            <div className="kitchen-grid">
              {kitchenStatuses.map((status) => {
                const orders = data.orders
                  .filter((o) => o.status === status)
                  .sort((a, b) =>
                    (a.confirmedAt ?? a.createdAt).localeCompare(b.confirmedAt ?? b.createdAt),
                  );
                return (
                  <section className="kitchen-column" key={status} aria-label={statuses[status]}>
                    <div className="column-heading">
                      <h3>{statuses[status]}</h3>
                      <span className="count">{orders.length}</span>
                    </div>
                    {orders.map((order) => (
                      <OrderCard key={order.id} order={order}>
                        {nextStatus(order, user.role) && (
                          <button
                            className="primary"
                            disabled={disabled}
                            onClick={() => transition(order)}
                          >
                            {order.status === 'confirmado'
                              ? 'Iniciar preparación'
                              : order.status === 'preparando'
                                ? 'Marcar listo'
                                : nextStatus(order, user.role) === 'en_reparto'
                                  ? 'Enviar a reparto'
                                  : 'Marcar entregado'}
                          </button>
                        )}
                        {attention && (
                          <div className="card-actions">
                            {canCloseOrder(order, user.role, 'cancelado') && (
                              <button
                                disabled={disabled}
                                onClick={() => setClosingOrder({ order, target: 'cancelado' })}
                              >
                                Cancelar pedido
                              </button>
                            )}
                            <button onClick={() => setHistoryOrder(order)}>Ver historial</button>
                          </div>
                        )}
                      </OrderCard>
                    ))}
                    {!orders.length && <p className="empty-state">Sin pedidos</p>}
                  </section>
                );
              })}
            </div>
          </section>
        )}

        {view === 'catalogo' && (
          <>
            <section className="panel">
              <div className="section-header">
                <div>
                  <h2>Productos del local</h2>
                  <p>La disponibilidad se guarda para todo el equipo.</p>
                </div>
                <span className="muted-label">{data.products.length} productos</span>
              </div>
              <div className="table-container">
                <table>
                  <caption className="visually-hidden">Catálogo y disponibilidad actual</caption>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th>Precio</th>
                      <th>Disponibilidad</th>
                      <th>Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.products.map((product) => (
                      <tr key={product.id}>
                        <td>
                          <strong>{product.name}</strong>
                          <span className="product-id">{product.sku}</span>
                        </td>
                        <td>{money(product.priceClp)}</td>
                        <td>
                          <span
                            className={`badge ${product.available ? 'badge-success' : 'badge-neutral'}`}
                          >
                            {product.available ? 'Disponible' : 'Agotado'}
                          </span>
                        </td>
                        <td>
                          <button
                            disabled={disabled}
                            aria-label={`${product.available ? 'Marcar agotado' : 'Marcar disponible'}: ${product.name}`}
                            onClick={() =>
                              void write({
                                path: `/products/${product.id}/availability`,
                                method: 'PATCH',
                                body: {
                                  available: !product.available,
                                  expectedVersion: product.version,
                                },
                              })
                            }
                          >
                            {product.available ? 'Marcar agotado' : 'Marcar disponible'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!data.products.length && <p className="empty-state">El catálogo está vacío.</p>}
              </div>
            </section>
            {data.settings && attention && (
              <section className="panel assistant-panel">
                <div className="section-header">
                  <div>
                    <h2>Asistente</h2>
                    <p>
                      {data.settings.assistantPaused
                        ? 'Pausa global activada'
                        : 'Pausa global desactivada'}{' '}
                      ·{' '}
                      {data.settings.estimatedMinutes === null
                        ? 'Sin tiempo de entrega estimado'
                        : `Estimación global: ${data.settings.estimatedMinutes} min`}
                    </p>
                    <p>
                      Estos controles guardan el modo de operación. El envío a canales depende de la
                      integración correspondiente.
                    </p>
                  </div>
                  <button
                    disabled={disabled}
                    onClick={() =>
                      void write({
                        path: '/settings/assistant',
                        method: 'PATCH',
                        body: {
                          assistantPaused: !data.settings!.assistantPaused,
                          expectedVersion: data.settings!.version,
                        },
                      })
                    }
                  >
                    {data.settings.assistantPaused ? 'Reactivar asistente' : 'Pausar asistente'}
                  </button>
                </div>
              </section>
            )}
          </>
        )}
        {view === 'metricas' && attention && (
          <MetricsPanel
            api={api}
            disabled={expired || !connected}
            onUnauthorized={onUnauthorized}
          />
        )}
        {attention &&
          view !== 'metricas' &&
          data.orders.some((order) => ['rechazado', 'cancelado'].includes(order.status)) && (
            <section className="panel closed-orders">
              <div className="section-header">
                <div>
                  <h2>Pedidos rechazados y cancelados</h2>
                  <p>Se conservan los motivos y responsables en su historial.</p>
                </div>
              </div>
              <div className="review-grid">
                {data.orders
                  .filter(
                    (order) =>
                      ['rechazado', 'cancelado'].includes(order.status) &&
                      (filter === 'all' || order.channel === filter),
                  )
                  .map((order) => (
                    <OrderCard key={order.id} order={order}>
                      <button onClick={() => setHistoryOrder(order)}>Ver historial</button>
                    </OrderCard>
                  ))}
              </div>
            </section>
          )}
        {closingOrder && (
          <CloseOrderDialog
            order={closingOrder.order}
            target={closingOrder.target}
            disabled={disabled}
            onClose={() => setClosingOrder(null)}
            onSubmit={async (reason) => {
              const success = await write({
                path: `/orders/${closingOrder.order.id}/status`,
                method: 'PATCH',
                body: {
                  status: closingOrder.target,
                  reason,
                  expectedVersion: closingOrder.order.version,
                  idempotencyKey: crypto.randomUUID(),
                },
              });
              if (success) setClosingOrder(null);
            }}
          />
        )}
        {historyOrder && (
          <HistoryDialog
            api={api}
            order={historyOrder}
            onUnauthorized={onUnauthorized}
            onClose={() => setHistoryOrder(null)}
          />
        )}
      </main>
    </div>
  );
}

function MarketplacePanel({
  api,
  admin,
  disabled,
  pendingWrite,
  retryDisabled,
  filter,
  onWrite,
  onUnauthorized,
  onDirtyChange,
}: {
  api: Api;
  admin: boolean;
  disabled: boolean;
  pendingWrite: Write | null;
  retryDisabled: boolean;
  filter: Channel | 'all';
  onWrite: (request?: Write, onSaved?: (result: unknown) => void) => Promise<boolean>;
  onUnauthorized: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [orders, setOrders] = useState<MarketplaceOrder[]>([]);
  const [events, setEvents] = useState<MarketplaceEvent[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [commands, setCommands] = useState<MarketplaceCommand[]>([]);
  const [error, setError] = useState('');
  const [reject, setReject] = useState<MarketplaceOrder | null>(null);
  const [reason, setReason] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [reconciliation, setReconciliation] = useState<{
    order: MarketplaceOrder;
    command: MarketplaceCommand;
  } | null>(null);
  const [verifiedStatus, setVerifiedStatus] = useState('');
  const [actionApplied, setActionApplied] = useState('');
  const [evidence, setEvidence] = useState('');
  const [verified, setVerified] = useState(false);
  const [reconciliationError, setReconciliationError] = useState('');
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const refresh = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    onDirtyChange(reject !== null || reconciliation !== null);
    return () => onDirtyChange(false);
  }, [reject, reconciliation, onDirtyChange]);
  useEffect(() => {
    if (!reject && !reconciliation) return;
    // Permite cerrar modales por teclado sin esperar un clic en el botón de salida.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || disabled) return;
      if (reconciliation) setReconciliation(null);
      else if (reject) setReject(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reject, reconciliation, disabled]);
  useEffect(() => {
    let active = true,
      loading = false;
    setCommands([]);
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const [rows, commands, events] = await Promise.all([
          api.list<MarketplaceOrder>('/marketplaces/orders'),
          expanded
            ? api.request<MarketplaceCommand[]>(`/marketplaces/orders/${expanded}/commands`)
            : Promise.resolve([]),
          api.list<MarketplaceEvent>('/marketplaces/events'),
        ]);
        if (active) {
          setOrders(rows);
          setCommands(commands);
          setEvents(events);
          setError('');
        }
      } catch (cause) {
        if (active)
          setError('No se pudieron actualizar los pedidos y operaciones de las plataformas.');
        if (cause instanceof ApiError && cause.status === 401) unauthorized.current();
      } finally {
        loading = false;
      }
    };
    refresh.current = load;
    void load();
    const interval = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [api, expanded]);

  const dispatch = async (id: string) => {
    await onWrite({ path: `/marketplaces/commands/${id}/dispatch`, method: 'POST', body: {} });
    await refresh.current();
  };
  const prepare = async (
    order: MarketplaceOrder,
    action: 'accept' | 'reject' | 'ready',
    reason?: string,
  ) => {
    setExpanded(order.id);
    let command: MarketplaceCommand | undefined;
    const saved = await onWrite(
      {
        path: `/marketplaces/orders/${order.id}/commands`,
        method: 'POST',
        body: { action, idempotencyKey: crypto.randomUUID(), ...(reason ? { reason } : {}) },
      },
      (result) => {
        if (result && typeof result === 'object' && 'id' in result)
          command = result as MarketplaceCommand;
      },
    );
    if (saved && command?.id) {
      setReject(null);
      await dispatch(command.id);
    }
    await refresh.current();
  };
  const shown = orders.filter((order) => filter === 'all' || filter === order.channel);
  const incidents = events.filter(
    (event) =>
      ['failed', 'human_required'].includes(event.status) &&
      (filter === 'all' || filter === event.channel),
  );
  return (
    <section className="panel marketplace-panel">
      <div className="section-header">
        <div>
          <h2>Pedidos recibidos de plataformas</h2>
          <p>La aceptación comercial y el paso a cocina se registran por separado.</p>
        </div>
      </div>
      {error && (
        <p className="error-message notification" role="alert">
          {error}
        </p>
      )}
      {!!incidents.length && (
        <section className="marketplace-incidents" aria-labelledby="marketplace-incidents-title">
          <div className="section-header">
            <div>
              <h3 id="marketplace-incidents-title">Incidencias de plataformas</h3>
              <p>
                El evento original permanece guardado, incluso si todavía no se pudo obtener o crear
                el pedido.
              </p>
            </div>
            <span className="count">{incidents.length}</span>
          </div>
          {incidents.map((event) => (
            <article className="conversation marketplace-event" key={event.id}>
              <div className="conversation-body">
                <h3>
                  {channels[event.channel]} · {event.externalOrderId}
                </h3>
                <p>
                  Entorno: {event.environment} ·{' '}
                  {event.status === 'failed' ? 'Procesamiento fallido' : 'Revisión humana'} ·
                  Intentos: {event.attempts}
                </p>
                <p>{event.reason || 'Revisa el evento y el pedido en la plataforma.'}</p>
              </div>
              {event.status === 'failed' && (
                <button
                  disabled={disabled}
                  onClick={async () => {
                    await onWrite({
                      path: `/marketplaces/events/${event.id}/retry`,
                      method: 'POST',
                      body: {},
                    });
                    await refresh.current();
                  }}
                >
                  Reintentar evento de plataforma
                </button>
              )}
            </article>
          ))}
        </section>
      )}
      <div className="review-grid">
        {shown.map((order) => (
          <article className="order-card" key={order.id}>
            <h3>
              {channels[order.channel]} · {order.externalOrderId}
            </h3>
            <p>
              Entorno: {order.environment} · Local: {order.storeId}
            </p>
            <p>
              Estado externo: {order.externalStatus} · Aceptación: {order.acceptanceStatus}
            </p>
            <p className="order-total">
              Importe original{' '}
              <strong>{providerMoney(order.totalAmount, order.moneyScale, order.currency)}</strong>
            </p>
            {order.reviewReason && <p className="error-message">Revisión: {order.reviewReason}</p>}
            {!order.orderId && (
              <p>
                El pedido recibido está conservado. Revisa los productos o la incidencia antes de
                generar su comanda interna.
              </p>
            )}
            {order.orderId && (
              <p>
                Pedido interno #{shortId(order.orderId)} · Se confirma para cocina en Revisión de
                pedidos.
              </p>
            )}
            <div className="card-actions">
              {order.acceptanceStatus === 'pending' && (
                <>
                  <button disabled={disabled} onClick={() => void prepare(order, 'accept')}>
                    Aceptar en plataforma
                  </button>
                  <button
                    disabled={disabled}
                    onClick={() => {
                      setReject(order);
                      setReason('');
                      setRejectError('');
                    }}
                  >
                    Rechazar en plataforma
                  </button>
                </>
              )}
              {order.acceptanceStatus === 'accepted' && order.canNotifyReady && (
                <button disabled={disabled} onClick={() => void prepare(order, 'ready')}>
                  Avisar listo a plataforma
                </button>
              )}
              <button onClick={() => setExpanded(expanded === order.id ? null : order.id)}>
                {expanded === order.id ? 'Ocultar operaciones' : 'Ver operaciones externas'}
              </button>
            </div>
            {expanded === order.id && (
              <div className="external-commands">
                {commands.map((command) => (
                  <div key={command.id}>
                    <p>
                      {command.action} · {command.status}
                    </p>
                    {command.lastError && (
                      <p
                        className={
                          command.lastError === 'STAFF_RECONCILED' ? 'small-text' : 'error-message'
                        }
                      >
                        {command.lastError === 'STAFF_RECONCILED'
                          ? 'Resultado conciliado por administración.'
                          : command.lastError}
                      </p>
                    )}
                    {['uncertain', 'sending'].includes(command.status) && (
                      <p className="pending-notice">
                        Comprueba el estado en el proveedor. No se reenvía automáticamente una
                        operación incierta.
                      </p>
                    )}
                    {['pending', 'failed'].includes(command.status) && (
                      <button disabled={disabled} onClick={() => void dispatch(command.id)}>
                        Ejecutar operación externa
                      </button>
                    )}
                    {admin && command.status === 'uncertain' && (
                      <button
                        disabled={disabled}
                        onClick={() => {
                          setReconciliation({ order, command });
                          setVerifiedStatus('');
                          setActionApplied('');
                          setEvidence('');
                          setVerified(false);
                          setReconciliationError('');
                        }}
                      >
                        Conciliar resultado verificado
                      </button>
                    )}
                  </div>
                ))}
                {!commands.length && <p>No hay operaciones externas registradas.</p>}
              </div>
            )}
          </article>
        ))}
        {!shown.length && (
          <p className="empty-state">No hay pedidos recibidos de plataformas en este canal.</p>
        )}
      </div>
      {reject && (
        <div className="modal-backdrop">
          <section
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reject-provider-title"
          >
            <h2 id="reject-provider-title">Rechazar en {channels[reject.channel]}</h2>
            <p>Referencia: {reject.externalOrderId}. Se enviará la solicitud al proveedor.</p>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (!reason.trim()) {
                  setRejectError('Indica el motivo del rechazo.');
                  return;
                }
                if (!disabled) await prepare(reject, 'reject', reason.trim());
              }}
            >
              <label>
                Motivo para la plataforma
                <textarea
                  required
                  maxLength={500}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={disabled}
                />
              </label>
              {rejectError && (
                <p className="error-message" role="alert">
                  {rejectError}
                </p>
              )}
              <div className="card-actions">
                <button type="button" disabled={disabled} onClick={() => setReject(null)}>
                  Volver sin cambios
                </button>
                <button className="danger" type="submit" disabled={disabled}>
                  Confirmar rechazo externo
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {admin && reconciliation && (
        <div className="modal-backdrop">
          <section
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reconcile-provider-title"
          >
            <h2 id="reconcile-provider-title">Conciliar operación externa</h2>
            <p>
              {channels[reconciliation.order.channel]} · {reconciliation.order.externalOrderId}
            </p>
            <p>
              Acción pendiente de comprobar:{' '}
              {reconciliation.command.action === 'accept'
                ? 'Aceptar pedido'
                : reconciliation.command.action === 'reject'
                  ? 'Rechazar pedido'
                  : 'Avisar listo'}
              .
            </p>
            <p>
              Verifica el resultado en la plataforma antes de continuar. Esta conciliación registra
              lo comprobado y no vuelve a enviar la operación.
            </p>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (disabled) return;
                const proof = evidence.trim();
                if (
                  !verified ||
                  !['pending', 'accepted', 'rejected', 'cancelled'].includes(verifiedStatus) ||
                  !['true', 'false'].includes(actionApplied) ||
                  proof.length < 10 ||
                  proof.length > 1000
                ) {
                  setReconciliationError(
                    'Selecciona el estado y el resultado de la acción, agrega evidencia de 10 a 1000 caracteres y confirma que verificaste el proveedor.',
                  );
                  return;
                }
                const expected =
                  reconciliation.command.action === 'reject' ? 'rejected' : 'accepted';
                if (actionApplied === 'true' && verifiedStatus !== expected) {
                  setReconciliationError(
                    `La acción declarada como aplicada requiere que el pedido figure ${expected === 'rejected' ? 'rechazado' : 'aceptado'} en la plataforma.`,
                  );
                  return;
                }
                setReconciliationError('');
                const saved = await onWrite({
                  path: `/marketplaces/commands/${reconciliation.command.id}/reconcile`,
                  method: 'POST',
                  body: {
                    acceptanceStatus: verifiedStatus,
                    actionApplied: actionApplied === 'true',
                    evidence: proof,
                    expectedAttempt: reconciliation.command.attempts,
                  },
                });
                if (saved) setReconciliation(null);
                await refresh.current();
              }}
            >
              <label>
                Estado verificado en plataforma
                <select
                  aria-label="Estado verificado en plataforma"
                  required
                  disabled={disabled}
                  value={verifiedStatus}
                  onChange={(event) => {
                    setVerifiedStatus(event.target.value);
                    setReconciliationError('');
                  }}
                >
                  <option value="">Seleccionar estado comprobado</option>
                  <option value="pending">Pendiente de aceptación</option>
                  <option value="accepted">Aceptado</option>
                  <option value="rejected">Rechazado</option>
                  <option value="cancelled">Cancelado</option>
                </select>
              </label>
              <label>
                ¿La acción se aplicó en el proveedor?
                <select
                  aria-label="¿La acción se aplicó en el proveedor?"
                  required
                  disabled={disabled}
                  value={actionApplied}
                  onChange={(event) => {
                    setActionApplied(event.target.value);
                    setReconciliationError('');
                  }}
                >
                  <option value="">Seleccionar resultado comprobado</option>
                  <option value="true">Sí, se aplicó</option>
                  <option value="false">No, no se aplicó</option>
                </select>
              </label>
              <label>
                Evidencia de la verificación
                <textarea
                  aria-label="Evidencia de la verificación"
                  required
                  minLength={10}
                  maxLength={1000}
                  rows={3}
                  disabled={disabled}
                  value={evidence}
                  onChange={(event) => setEvidence(event.target.value)}
                  placeholder="Referencia y momento de la comprobación, sin secretos ni datos personales."
                />
              </label>
              <label className="review-acknowledgement">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={verified}
                  onChange={(event) => setVerified(event.target.checked)}
                />{' '}
                Verifiqué el estado en el proveedor y la evidencia indicada
              </label>
              {reconciliationError && (
                <p className="error-message" role="alert">
                  {reconciliationError}
                </p>
              )}
              {pendingWrite?.path ===
                `/marketplaces/commands/${reconciliation.command.id}/reconcile` && (
                <div className="pending-notice" role="alert">
                  <p>
                    El resultado de esta conciliación sigue sin confirmar. Reintenta la misma
                    solicitud para comprobarlo.
                  </p>
                  <button
                    type="button"
                    disabled={retryDisabled}
                    onClick={async () => {
                      const saved = await onWrite();
                      if (saved) setReconciliation(null);
                      await refresh.current();
                    }}
                  >
                    Reintentar conciliación
                  </button>
                </div>
              )}
              <div className="card-actions">
                <button type="button" disabled={disabled} onClick={() => setReconciliation(null)}>
                  Volver sin conciliar
                </button>
                <button className="primary" type="submit" disabled={disabled || !verified}>
                  Guardar conciliación
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}

function CloseOrderDialog({
  order,
  target,
  disabled,
  onClose,
  onSubmit,
}: {
  order: Order;
  target: 'rechazado' | 'cancelado';
  disabled: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !disabled && !submitting.current) closeRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled]);
  return (
    <div className="modal-backdrop">
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-order-title"
      >
        <h2 id="close-order-title">
          {target === 'rechazado' ? 'Rechazar' : 'Cancelar'} pedido #{shortId(order.id)}
        </h2>
        <p>Esta acción se registra con tu usuario y no se puede deshacer.</p>
        {order.marketplace && (
          <p className="pending-notice">
            Este cambio interno no prueba la cancelación en la plataforma. Comprueba su estado
            externo y gestiona la solicitud correspondiente.
          </p>
        )}
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (submitting.current || disabled) return;
            if (!reason.trim()) {
              setError('Indica un motivo para continuar.');
              return;
            }
            setError('');
            submitting.current = true;
            try {
              await onSubmit(reason.trim());
            } finally {
              submitting.current = false;
            }
          }}
        >
          <label>
            Motivo
            <textarea
              autoFocus
              required
              maxLength={500}
              rows={3}
              value={reason}
              disabled={disabled}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}
          <div className="card-actions">
            <button type="button" disabled={disabled} onClick={onClose}>
              Volver sin cambios
            </button>
            <button className="danger" type="submit" disabled={disabled}>
              {target === 'rechazado' ? 'Confirmar rechazo' : 'Confirmar cancelación'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function HistoryDialog({
  api,
  order,
  onUnauthorized,
  onClose,
}: {
  api: Api;
  order: Order;
  onUnauthorized: () => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<OrderHistory[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  useEffect(() => {
    let active = true;
    void api
      .request<OrderHistory[]>(`/orders/${order.id}/history`)
      .then((rows) => {
        if (active) setRows(rows);
      })
      .catch((cause) => {
        if (active) setError('No se pudo consultar el historial. Intenta de nuevo.');
        if (cause instanceof ApiError && cause.status === 401) onUnauthorized();
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, order.id, onUnauthorized]);
  return (
    <div className="modal-backdrop">
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-history-title"
      >
        <div className="section-header">
          <h2 id="order-history-title">Historial #{shortId(order.id)}</h2>
          <button onClick={onClose}>Cerrar historial</button>
        </div>
        {loading && <p>Cargando historial…</p>}
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        <ol className="history-list">
          {rows.map((row) => (
            <li key={row.id}>
              <strong>
                {row.fromStatus ? `${statuses[row.fromStatus]} → ` : ''}
                {statuses[row.toStatus]}
              </strong>
              <p>
                {new Date(row.createdAt).toLocaleString('es-CL')} · Responsable #
                {shortId(row.actorId)}
              </p>
              {row.reason && <p>Motivo: {row.reason}</p>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Summary({ value, label }: { value: string; label: string }) {
  return (
    <div className="summary-card">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function OrderCard({ order, children }: { order: Order; children?: React.ReactNode }) {
  return (
    <article className="order-card">
      <div className="order-top">
        <strong title={order.id}>#{shortId(order.id)}</strong>
        <span className="small-text">Hace {age(order.confirmedAt ?? order.createdAt)}</span>
      </div>
      <div className="conversation-title">
        <span className="channel-label">{channels[order.channel]}</span>
        <span className="badge badge-neutral">{statuses[order.status]}</span>
      </div>
      {order.externalOrderId && <p>Referencia: {order.externalOrderId}</p>}
      {order.status === 'confirmado' && order.kitchenPosition != null && (
        <p className="order-note">
          <strong>Puesto {order.kitchenPosition} en la fila de espera de cocina</strong>
        </p>
      )}
      <ul className="order-lines">
        {order.items.map((item, index) => (
          <li key={index}>
            <strong>
              {item.quantity} × {item.productName}
            </strong>
            <span>{money(item.unitPriceClp * item.quantity)}</span>
            {item.notes && <p className="order-note">{item.notes}</p>}
          </li>
        ))}
      </ul>
      <p className="order-note">
        <strong>{order.deliveryMode === 'retiro' ? 'Retiro en local' : 'Delivery'}</strong>
        {order.deliveryAddress && ` · ${order.deliveryAddress}`}
      </p>
      {order.notes && <p className="order-note">{order.notes}</p>}
      <p className="order-total">
        Total guardado <strong>{money(order.totalClp)}</strong>
      </p>
      {order.marketplace && (
        <div className="external-order">
          <p>
            <strong>
              Importe original:{' '}
              {providerMoney(
                order.marketplace.totalAmount,
                order.marketplace.moneyScale,
                order.marketplace.currency,
              )}
            </strong>
          </p>
          <p>
            Estado externo: {order.marketplace.externalStatus} · Aceptación:{' '}
            {order.marketplace.acceptanceStatus}
          </p>
          {order.marketplace.financialMismatch && (
            <p className="error-message">
              El importe externo difiere del catálogo local. Revisa la información antes de
              confirmar; no se cambia el monto cobrado.
            </p>
          )}
        </div>
      )}
      {order.estimatedMinutes !== null && <p>Estimación informada: {order.estimatedMinutes} min</p>}
      {children}
    </article>
  );
}

function ConversationPanel({
  api,
  conversation,
  disabled,
  onClose,
  onWrite,
  onUnauthorized,
  replyDraft,
  onReplyDraft,
}: {
  api: Api;
  conversation: Conversation;
  disabled: boolean;
  onClose: () => void;
  onWrite: (request: Write) => Promise<boolean>;
  onUnauthorized: () => void;
  replyDraft: string;
  onReplyDraft: (value: string) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [outbound, setOutbound] = useState<OutboundResponse[]>([]);
  const [error, setError] = useState('');
  const [copyError, setCopyError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [usefulSelections, setUsefulSelections] = useState<Record<string, string>>({});
  const replyInputId = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'start' });
  }, []);
  const reload = useRef<() => Promise<void>>(async () => {});
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  useEffect(() => {
    let active = true;
    let loading = false;
    setMessages([]);
    setOutbound([]);
    setError('');
    setCopyError('');
    setCopyNotice('');
    setUsefulSelections({});
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const [result, responses] = await Promise.all([
          api.list<Message>(`/conversations/${conversation.id}/messages`),
          api.list<OutboundResponse>(`/conversations/${conversation.id}/outbound`),
        ]);
        if (active) {
          setMessages(result.reverse());
          setOutbound(responses);
          setError('');
        }
      } catch (cause) {
        if (active) {
          setError('No se pudieron actualizar los mensajes y las respuestas preparadas.');
          if (cause instanceof ApiError && cause.status === 401) unauthorized.current();
        }
      } finally {
        loading = false;
      }
    };
    reload.current = load;
    void load();
    const interval = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [api, conversation.id]);

  async function copyResponse(response: OutboundResponse) {
    setCopyError('');
    setCopyNotice('');
    try {
      await navigator.clipboard.writeText(response.body);
      setCopyNotice(
        'Respuesta copiada. Debes enviarla por el canal correspondiente; copiar no realiza un envío.',
      );
    } catch {
      setCopyError('No se pudo copiar la respuesta. Selecciona y copia el texto manualmente.');
    }
  }

  async function dispatch(response: OutboundResponse) {
    const saved = await onWrite({
      path: `/channels/outbound/${response.id}/dispatch`,
      method: 'POST',
      body: {},
    });
    if (saved) await reload.current();
  }

  async function replySimulated(event: FormEvent) {
    event.preventDefault();
    if (disabled || !replyDraft.trim() || !conversation.simulation || conversation.mode !== 'human')
      return;
    const saved = await onWrite({
      path: `/conversations/${conversation.id}/reply-simulated`,
      method: 'POST',
      body: { externalMessageId: `human-sim:${crypto.randomUUID()}`, body: replyDraft },
    });
    if (saved) await reload.current();
  }

  const outboundLabel = (response: OutboundResponse) => {
    if (response.status === 'suggested') return 'Sugerencia · no enviada';
    if (response.status === 'uncertain') return 'Resultado incierto · revisa el proveedor';
    if (response.status === 'sending')
      return 'Envío en curso · revisa el proveedor antes de repetir';
    if (response.status === 'cancelled') return 'Respuesta cancelada';
    if (response.mode === 'simulated')
      return response.status === 'simulated'
        ? 'Simulación completada · sin envío al proveedor'
        : 'Simulación · sin envío al proveedor';
    if (response.status === 'failed') return 'Falló el intento de respuesta';
    if (response.status === 'sent') return 'Envío registrado por el proveedor';
    return 'Respuesta pendiente';
  };
  return (
    <section
      ref={panel}
      id={`conversation-messages-${conversation.id}`}
      className="panel message-panel"
    >
      <div className="section-header">
        <div>
          <h2>Mensajes · {conversation.externalCustomerId}</h2>
          <p>
            {channels[conversation.channel]} ·{' '}
            {conversation.mode === 'human' ? 'Atención humana' : 'Modo automático'}
          </p>
        </div>
        <div className="card-actions">
          <button
            disabled={disabled}
            onClick={() =>
              void onWrite({
                path: `/conversations/${conversation.id}/${conversation.mode === 'human' ? 'resume' : 'takeover'}`,
                method: 'POST',
                body: undefined,
              })
            }
          >
            {conversation.mode === 'human' ? 'Reactivar conversación' : 'Tomar conversación'}
          </button>
          <button onClick={onClose}>Cerrar mensajes</button>
        </div>
      </div>
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      <details className="message-group" open>
        <summary>
          <span className="message-group-title">Historial de mensajes</span>
          <span className="count">{messages.length}</span>
        </summary>
        <div className="messages">
          {messages.map((message) => (
            <article className={`message ${message.direction}`} key={message.id}>
              <span className="small-text">
                {message.direction === 'inbound' ? 'Cliente' : 'Registro de salida'} ·{' '}
                {new Date(message.receivedAt).toLocaleString('es-CL')}
              </span>
              <p>{message.body}</p>
              {message.direction === 'inbound' &&
                (message.usefulResponse ? (
                  <p className="small-text useful-assessed">
                    Respuesta útil evaluada ·{' '}
                    {message.firstUsefulResponseAt
                      ? new Date(message.firstUsefulResponseAt).toLocaleString('es-CL')
                      : 'registro conservado'}
                  </p>
                ) : (
                  <div className="useful-assessment">
                    <label>
                      Respuesta útil para consulta #{shortId(message.id)}
                      <select
                        aria-label={`Respuesta útil para consulta #${shortId(message.id)}`}
                        disabled={disabled}
                        value={usefulSelections[message.id] ?? ''}
                        onChange={(event) =>
                          setUsefulSelections((current) => ({
                            ...current,
                            [message.id]: event.target.value,
                          }))
                        }
                      >
                        <option value="">Seleccionar respuesta registrada</option>
                        {messages
                          .filter(
                            (candidate) =>
                              candidate.direction === 'outbound' &&
                              Date.parse(candidate.receivedAt) >= Date.parse(message.receivedAt),
                          )
                          .map((candidate) => (
                            <option key={candidate.id} value={candidate.id}>
                              {new Date(candidate.receivedAt).toLocaleTimeString('es-CL')} ·{' '}
                              {candidate.body.slice(0, 120)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <p className="small-text">
                      Evalúa si resuelve la consulta. Un saludo solo no alcanza; la evaluación queda
                      registrada y no certifica entrega por el proveedor.
                    </p>
                    <button
                      disabled={disabled || !usefulSelections[message.id]}
                      onClick={async () => {
                        const saved = await onWrite({
                          path: `/conversations/${conversation.id}/messages/${message.id}/useful-response`,
                          method: 'POST',
                          body: { responseMessageId: usefulSelections[message.id] },
                        });
                        if (saved) await reload.current();
                      }}
                    >
                      Marcar respuesta útil
                    </button>
                  </div>
                ))}
            </article>
          ))}
          {!messages.length && <p className="empty-state">No hay mensajes para mostrar.</p>}
        </div>
      </details>
      {conversation.simulation && (
        <details className="message-group" open={conversation.mode === 'human' || !!replyDraft}>
          <summary>
            <span className="message-group-title">Respuesta humana al cliente virtual</span>
            {replyDraft && <span className="badge badge-warning">Borrador</span>}
          </summary>
          <form className="simulated-reply" onSubmit={(event) => void replySimulated(event)}>
            <p className="small-text">
              Entrega local simulada. No envía mensajes a WhatsApp ni cambia el estado de un pedido.
            </p>
            {conversation.mode !== 'human' && (
              <p className="small-text">Toma la conversación para responder al cliente virtual.</p>
            )}
            {/* useId evita colisiones de id entre conversaciones y mantiene la asociación estática del label */}
            <label htmlFor={replyInputId}>Respuesta simulada</label>
            <textarea
              id={replyInputId}
              maxLength={4000}
              rows={3}
              disabled={disabled || conversation.mode !== 'human'}
              value={replyDraft}
              onChange={(event) => onReplyDraft(event.target.value)}
              placeholder="Escribe la respuesta del personal…"
            />
            <div className="card-actions">
              <button
                className="primary"
                type="submit"
                disabled={disabled || conversation.mode !== 'human' || !replyDraft.trim()}
              >
                Enviar respuesta simulada
              </button>
              <button
                type="button"
                disabled={disabled || !replyDraft}
                onClick={() => onReplyDraft('')}
              >
                Descartar respuesta
              </button>
            </div>
          </form>
        </details>
      )}
      <details className="message-group">
        <summary>
          <span className="message-group-title">Respuestas preparadas</span>
          <span className="count">{outbound.length}</span>
        </summary>
        <p className="message-group-hint">
          El estado de una respuesta es independiente del estado del pedido.
        </p>
        {copyError && (
          <p className="error-message" role="alert">
            {copyError}
          </p>
        )}
        {copyNotice && (
          <p className="success-message" role="status">
            {copyNotice}
          </p>
        )}
        <div className="messages">
          {outbound.map((response) => (
            <article className="message outbound" key={response.id}>
              <span
                className={`badge ${response.status === 'suggested' || response.status === 'uncertain' || response.status === 'failed' ? 'badge-warning' : 'badge-neutral'}`}
              >
                {outboundLabel(response)}
              </span>
              <p>{response.body}</p>
              <span className="small-text">
                {channels[response.channel]} ·{' '}
                {new Date(response.createdAt).toLocaleString('es-CL')} · Intentos:{' '}
                {response.attempts}
              </span>
              {response.providerStatus && (
                <p className="small-text">
                  Estado informado por el proveedor:{' '}
                  {response.providerStatus === 'delivered'
                    ? 'entregado'
                    : response.providerStatus === 'read'
                      ? 'leído'
                      : response.providerStatus === 'failed'
                        ? 'fallido'
                        : 'enviado'}
                </p>
              )}
              {response.lastError && <p className="error-message">Detalle: {response.lastError}</p>}
              {(response.status === 'uncertain' || response.status === 'sending') && (
                <p>Comprueba el resultado en el proveedor antes de intentar otra respuesta.</p>
              )}
              <div className="card-actions">
                {response.status === 'suggested' && (
                  <button type="button" onClick={() => void copyResponse(response)}>
                    Copiar respuesta
                  </button>
                )}
                {((response.mode === 'simulated' && response.status === 'pending') ||
                  (response.mode !== 'manual' && response.status === 'failed')) && (
                  <button
                    className="primary"
                    type="button"
                    disabled={disabled}
                    onClick={() => void dispatch(response)}
                  >
                    {response.status === 'failed' ? 'Reintentar respuesta' : 'Ejecutar simulación'}
                  </button>
                )}
              </div>
            </article>
          ))}
          {!outbound.length && (
            <p className="empty-state">No hay respuestas preparadas para esta conversación.</p>
          )}
        </div>
      </details>
    </section>
  );
}
