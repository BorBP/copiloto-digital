import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Api, ApiError } from './api';
import { demoMode } from './demo';
import { DemoLogin, DemoSession } from './demo-view';
import type { Session } from './types';
import { Workspace } from './workspace';
import './styles.css';

// La demo web comparte dominio con su API; el escritorio usa el servidor configurado.
const server = demoMode
  ? window.location.origin
  : import.meta.env.VITE_API_URL || 'http://127.0.0.1:3001';

function Login({
  onLogin,
  expired = false,
}: {
  onLogin: (session: Session) => void;
  expired?: boolean;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  return (
    <div className={expired ? 'login-overlay' : 'login-page'}>
      <form
        className="login-card"
        onSubmit={async (event) => {
          event.preventDefault();
          if (submitting.current) return;
          submitting.current = true;
          setBusy(true);
          setError('');
          try {
            const session = await new Api(server).request<Session>('/auth/login', 'POST', {
              username,
              password,
            });
            setPassword('');
            onLogin(session);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'No se pudo iniciar sesión.');
          } finally {
            submitting.current = false;
            setBusy(false);
          }
        }}
      >
        <span className="brand-icon" aria-hidden="true">
          C
        </span>
        <p className="eyebrow">COPILOTO DIGITAL</p>
        <h1>{expired ? 'Tu sesión expiró' : 'Todo listo para atender'}</h1>
        <p>
          {expired
            ? 'Inicia sesión con tu usuario para continuar con el trabajo pendiente.'
            : 'Ingresa con tu usuario del local.'}
        </p>
        <fieldset disabled={busy}>
          <label>
            Usuario
            <input
              autoFocus
              autoComplete="username"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              maxLength={64}
            />
          </label>
          <label>
            Contraseña
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              maxLength={128}
            />
          </label>
          <button className="primary" type="submit">
            {busy ? 'Ingresando…' : 'Iniciar sesión'}
          </button>
        </fieldset>
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        <p className="small-text">Servidor: {server}</p>
      </form>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [expired, setExpired] = useState(false);
  const api = useMemo(() => new Api(server, session?.token), [session?.token]);
  useEffect(() => {
    if (!session) return;
    const timeout = setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(session.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [session]);
  const login = (value: Session) => {
    setSession(value);
    setExpired(false);
  };
  if (demoMode && (!session || expired)) return <DemoLogin server={server} onLogin={login} />;
  if (!session) return <Login onLogin={login} />;
  return (
    <>
      <div inert={expired || undefined} aria-hidden={expired || undefined}>
        <Workspace
          key={session.user.id}
          api={api}
          user={session.user}
          expired={expired}
          onUnauthorized={() => setExpired(true)}
          onLogout={async () => {
            try {
              await api.request('/auth/logout', 'POST');
            } catch (cause) {
              if (!(cause instanceof ApiError && cause.status === 401)) throw cause;
            }
            setSession(null);
            setExpired(false);
          }}
        />
      </div>
      {expired && <Login expired onLogin={login} />}
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Falta el contenedor principal.');
createRoot(root).render(
  <StrictMode>
    {demoMode ? (
      <DemoSession>
        <App />
      </DemoSession>
    ) : (
      <App />
    )}
  </StrictMode>,
);
