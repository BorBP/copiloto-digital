import { useEffect, useState, type ReactNode } from 'react';
import { Api } from './api';
import { sendRepeatedOrder, simulateCustomer } from './demo';
import { shortId } from './presentation';
import type { Product, Role, Session } from './types';

const MAX_SESSION_MS = 15 * 60 * 1000;
const MAX_HIDDEN_MS = 60 * 1000;
const roles: { role: Role; label: string; detail: string }[] = [
  { role: 'atencion', label: 'Entrar como atención', detail: 'Recibe y confirma pedidos' },
  { role: 'cocina', label: 'Entrar como cocina', detail: 'Prepara lo confirmado' },
  { role: 'admin', label: 'Entrar como administración', detail: 'Cambia precios y catálogo' },
];

const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : 'No se pudo completar la operación.';

/** Cierra la app cuando nadie la usa, para no mantener encendido el servidor gratuito. */
export function DemoSession({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const pause = () => setPaused(true);
    const session = setTimeout(pause, MAX_SESSION_MS);
    let hidden: ReturnType<typeof setTimeout> | undefined;
    const visibility = () => {
      clearTimeout(hidden);
      if (document.visibilityState === 'hidden') hidden = setTimeout(pause, MAX_HIDDEN_MS);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearTimeout(session);
      clearTimeout(hidden);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [paused]);
  if (paused)
    return (
      <div className="login-page">
        <div className="login-card">
          <h1>Demo en pausa</h1>
          <p>La detuvimos porque llevaba un rato abierta. Puedes entrar de nuevo cuando quieras.</p>
          <button className="primary" onClick={() => setPaused(false)}>
            Continuar
          </button>
        </div>
      </div>
    );
  return (
    <>
      <p className="demo-banner">
        Demo pública con datos ficticios. No ingreses datos reales: otros visitantes pueden verlos.
      </p>
      {children}
    </>
  );
}

export function DemoLogin({
  server,
  onLogin,
}: {
  server: string;
  onLogin: (session: Session) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function enter(role: Role) {
    setBusy(true);
    setError('');
    try {
      onLogin(await new Api(server).request<Session>('/demo/login', 'POST', { role }));
    } catch {
      setError('La demo está iniciando. Espera unos segundos e intenta de nuevo.');
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <div className="login-card">
        <span className="brand-icon" aria-hidden="true">
          C
        </span>
        <p className="eyebrow">COPILOTO DIGITAL</p>
        <h1>Prueba el sistema</h1>
        <p>Elige un rol. No necesitas registrarte; la primera carga puede tardar unos segundos.</p>
        <div className="demo-roles">
          {roles.map(({ role, label, detail }) => (
            <button
              key={role}
              className={role === 'atencion' ? 'primary' : undefined}
              disabled={busy}
              onClick={() => void enter(role)}
            >
              {label}
              <span>{detail}</span>
            </button>
          ))}
        </div>
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export function DemoPanel({
  api,
  products,
  disabled,
  onDone,
}: {
  api: Api;
  products: Product[];
  disabled: boolean;
  onDone: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string[]>([]);
  const [error, setError] = useState('');
  async function run(action: () => Promise<string[]>) {
    setBusy(true);
    setResult([]);
    setError('');
    try {
      setResult(await action());
    } catch (cause) {
      setError(describe(cause));
    } finally {
      await onDone();
      setBusy(false);
    }
  }
  return (
    <section className="panel demo-panel" aria-labelledby="demo-title">
      <div className="section-header">
        <div>
          <h2 id="demo-title">Pon a prueba el servidor</h2>
          <p>Estas acciones usan la misma API que el resto de la pantalla.</p>
        </div>
      </div>
      <div className="card-actions">
        <button
          className="primary"
          disabled={disabled || busy}
          onClick={() =>
            void run(async () => {
              const sent = await sendRepeatedOrder(api, products);
              return [
                `Primer envío: se creó el pedido #${shortId(sent.orderId)}.`,
                sent.duplicated
                  ? 'Segundo envío: se creó otro pedido. Esto es un error.'
                  : 'Segundo envío idéntico: el servidor devolvió el mismo pedido, sin duplicarlo.',
                sent.conflictRejected
                  ? 'Tercer envío, misma clave con otra cantidad: rechazado.'
                  : 'Tercer envío, misma clave con otra cantidad: aceptado. Esto es un error.',
              ];
            })
          }
        >
          Enviar un pedido dos veces
        </button>
        <button
          disabled={disabled || busy}
          onClick={() =>
            void run(async () => {
              const orderId = await simulateCustomer(api);
              return [
                'Un cliente ficticio escribió: «quiero 2 completos italianos y 1 bebida para retiro».',
                orderId
                  ? `El asistente preparó el borrador #${shortId(orderId)}. Cocina no lo verá hasta que lo confirmes.`
                  : 'El asistente dejó la conversación para revisión del personal.',
              ];
            })
          }
        >
          Simular mensaje de un cliente
        </button>
      </div>
      <div role="status">
        {result.length > 0 && (
          <ol className="demo-result">
            {result.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        )}
      </div>
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
