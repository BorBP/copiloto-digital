import { useRef, useState } from 'react';
import type { OrderDraft, OrderDraftUpdate } from '@copiloto/contracts';
import type { Channel, Conversation, Order, Product } from './types';
import { channels, money, shortId } from './presentation';

export function OrderEditor({
  order,
  products,
  conversations,
  disabled,
  onSave,
  onClose,
}: {
  order: Order | null;
  products: Product[];
  conversations: Conversation[];
  disabled: boolean;
  onSave: (body: OrderDraft | OrderDraftUpdate) => Promise<boolean>;
  onClose: () => void;
}) {
  const [channel, setChannel] = useState<Channel>(order?.channel ?? 'manual');
  const [externalOrderId, setExternalOrderId] = useState(order?.externalOrderId ?? '');
  const [conversationId, setConversationId] = useState(order?.conversationId ?? '');
  const [mode, setMode] = useState<'retiro' | 'delivery'>(order?.deliveryMode ?? 'retiro');
  const [address, setAddress] = useState(order?.deliveryAddress ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [items, setItems] = useState(
    order?.items.map(({ productId, quantity, notes }) => ({ productId, quantity, notes })) ?? [
      { productId: '', quantity: 1, notes: '' },
    ],
  );
  const [error, setError] = useState('');
  const saving = useRef(false);
  const update = (index: number, value: Partial<(typeof items)[number]>) =>
    setItems((rows) => rows.map((row, i) => (i === index ? { ...row, ...value } : row)));
  const estimate = items.reduce(
    (sum, item) =>
      sum + (products.find((p) => p.id === item.productId)?.priceClp ?? 0) * item.quantity,
    0,
  );
  return (
    <section className="panel editor" aria-labelledby="editor-title">
      <div className="section-header">
        <div>
          <h2 id="editor-title">{order ? `Editar #${shortId(order.id)}` : 'Nuevo pedido'}</h2>
          <p>Guarda el borrador y revisa el resumen antes de confirmar.</p>
        </div>
        <button disabled={disabled} onClick={onClose}>
          Cerrar
        </button>
      </div>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving.current) return;
          setError('');
          if (
            items.some(
              (item) =>
                !item.productId ||
                !Number.isInteger(item.quantity) ||
                item.quantity < 1 ||
                item.quantity > 100,
            )
          ) {
            setError('Selecciona los productos y cantidades entre 1 y 100.');
            return;
          }
          saving.current = true;
          try {
            const common = {
              deliveryMode: mode,
              ...(mode === 'delivery' ? { deliveryAddress: address.trim() } : {}),
              items,
              notes,
            };
            const success = await onSave(
              order
                ? { ...common, expectedVersion: order.version }
                : {
                    ...common,
                    channel,
                    ...(conversationId ? { conversationId } : {}),
                    ...(externalOrderId.trim() ? { externalOrderId: externalOrderId.trim() } : {}),
                    idempotencyKey: crypto.randomUUID(),
                  },
            );
            if (success) onClose();
          } finally {
            saving.current = false;
          }
        }}
      >
        <fieldset disabled={disabled}>
          <div className="form-grid">
            <label>
              Canal
              <select
                aria-label="Canal"
                value={channel}
                disabled={!!order}
                onChange={(e) => {
                  setChannel(e.target.value as Channel);
                  setConversationId('');
                }}
              >
                {Object.entries(channels).map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Conversación de origen (opcional)
              <select
                aria-label="Conversación de origen (opcional)"
                value={conversationId}
                disabled={!!order}
                onChange={(event) => setConversationId(event.target.value)}
              >
                <option value="">Sin conversación vinculada</option>
                {conversations
                  .filter((item) => item.channel === channel)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.externalCustomerId} · #{shortId(item.id)}
                    </option>
                  ))}
                {order?.conversationId &&
                  !conversations.some((item) => item.id === order.conversationId) && (
                    <option value={order.conversationId}>
                      Conversación #{shortId(order.conversationId)}
                    </option>
                  )}
              </select>
            </label>
            <label>
              Identificador externo (opcional)
              <input
                value={externalOrderId}
                disabled={!!order}
                maxLength={200}
                onChange={(e) => setExternalOrderId(e.target.value)}
              />
            </label>
            <label>
              Entrega
              <select
                aria-label="Entrega"
                value={mode}
                onChange={(e) => setMode(e.target.value as 'retiro' | 'delivery')}
              >
                <option value="retiro">Retiro en local</option>
                <option value="delivery">Delivery</option>
              </select>
            </label>
            {mode === 'delivery' && (
              <label>
                Dirección
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  maxLength={500}
                  required
                />
              </label>
            )}
          </div>
          <div className="editor-items">
            {items.map((item, index) => (
              <div className="editor-line" key={index}>
                <label>
                  Producto {index + 1}
                  <select
                    required
                    value={item.productId}
                    onChange={(e) => update(index, { productId: e.target.value })}
                  >
                    <option value="">Seleccionar producto</option>
                    {products.map((p) => (
                      <option
                        key={p.id}
                        value={p.id}
                        disabled={!p.available && p.id !== item.productId}
                      >
                        {p.name} · {money(p.priceClp)}
                        {p.available ? '' : ' · Agotado'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Cantidad {index + 1}
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    required
                    value={item.quantity || ''}
                    onChange={(e) => update(index, { quantity: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Observaciones {index + 1}
                  <input
                    value={item.notes}
                    maxLength={500}
                    placeholder="Ej. sin tomate"
                    onChange={(e) => update(index, { notes: e.target.value })}
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Quitar producto ${index + 1}`}
                  disabled={items.length === 1}
                  onClick={() => setItems((rows) => rows.filter((_, i) => i !== index))}
                >
                  Quitar
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            disabled={items.length >= 100}
            onClick={() => setItems((rows) => [...rows, { productId: '', quantity: 1, notes: '' }])}
          >
            + Agregar producto
          </button>
          <label>
            Observaciones del pedido
            <textarea
              aria-label="Observaciones del pedido"
              value={notes}
              maxLength={1000}
              rows={2}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <div className="editor-footer">
            <p>
              Estimación: <strong>{money(estimate)}</strong>
              <span className="small-text">El servidor calcula el total al guardar.</span>
            </p>
            <button className="primary" type="submit">
              {order ? 'Guardar cambios y recalcular' : 'Guardar borrador'}
            </button>
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
