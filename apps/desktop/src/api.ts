import type { PendingStore } from './recovery';

export class ApiError extends Error {
  status: number;
  code: string;
  requestId?: string;
  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export function backendUrl(value: string): string {
  const url = new URL(value);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('Usa una dirección HTTPS o HTTP local, sin ruta ni credenciales.');
  }
  return url.origin;
}

export class Api {
  base: string;
  token: string;
  timeoutMs: number;
  constructor(base: string, token = '', timeoutMs = 12000) {
    this.base = backendUrl(base);
    this.token = token;
    this.timeoutMs = timeoutMs;
  }
  async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    // Requests carry the session token. Validate the resolved destination before
    // fetch so malformed paths cannot change host/port when this client is used
    // outside the renderer's additional CSP protection.
    let target: URL;
    try {
      const hasUnsafeChars = [...path].some((ch) => ch === '\\' || ch.charCodeAt(0) <= 0x20);
      if (
        typeof path !== 'string' ||
        !path.startsWith('/') ||
        path.startsWith('//') ||
        hasUnsafeChars
      )
        throw new Error();
      target = new URL(path, this.base);
      if (target.origin !== this.base || target.username || target.password || target.hash)
        throw new Error();
    } catch {
      throw new ApiError(
        422,
        'INVALID_API_PATH',
        'La solicitud debe usar una ruta del servidor configurado.',
      );
    }
    let response: Response;
    try {
      response = await fetch(target.href, {
        method,
        headers: {
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
      });
    } catch {
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        'No se pudo contactar al servidor. Si estabas guardando, el resultado aún no está confirmado.',
      );
    }
    if (response.status === 204) return undefined as T;
    let data: { code?: string; message?: string; requestId?: string };
    try {
      data = (await response.json()) as { code?: string; message?: string; requestId?: string };
    } catch {
      throw new ApiError(
        0,
        'INVALID_RESPONSE',
        'No se pudo leer la respuesta. Comprueba el resultado antes de repetir la operación.',
      );
    }
    if (!response.ok)
      throw new ApiError(
        response.status,
        data.code ?? 'HTTP_ERROR',
        data.message ?? 'No se pudo completar la operación.',
        data.requestId,
      );
    return data as T;
  }
  // The API caps lists at 100. Fetch all pages so old pending tickets never vanish.
  async list<T>(path: string): Promise<T[]> {
    const rows: T[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await this.request<T[]>(
        `${path}${path.includes('?') ? '&' : '?'}limit=100&offset=${offset}`,
      );
      rows.push(...page);
      if (page.length < 100) return rows;
    }
  }
}

export interface Write {
  path: string;
  method: 'POST' | 'PATCH';
  body: unknown;
}

// Keep an immutable request after an ambiguous network failure. Retrying uses
// the exact same body (including UUID/version), never a second order command.
export class WriteQueue {
  pending: Write | null = null;
  running = false;
  recoveryError = '';
  private readonly store?: PendingStore;
  constructor(store?: PendingStore) {
    this.store = store;
    try {
      this.pending = store?.load() ?? null;
    } catch {
      this.recoveryError =
        'No se pudo leer la operación local pendiente. Solicita soporte antes de crear otro pedido en este equipo.';
    }
  }
  async run<T>(api: Api, write?: Write): Promise<T> {
    if (this.recoveryError) throw new Error(this.recoveryError);
    if (this.running) throw new Error('Ya hay una operación en curso.');
    if (write && this.pending)
      throw new Error('Resuelve la operación pendiente antes de guardar otro cambio.');
    if (write) this.pending = structuredClone(write);
    if (!this.pending) throw new Error('No hay una operación pendiente.');
    this.running = true;
    try {
      // Persist before the network request, including its original UUID/version.
      // If local persistence fails, nothing is sent and the command stays pending.
      this.store?.save(this.pending);
      const result = await api.request<T>(
        this.pending.path,
        this.pending.method,
        this.pending.body,
      );
      this.store?.clear();
      this.pending = null;
      return result;
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 401
      ) {
        this.store?.clear();
        this.pending = null;
      }
      throw error;
    } finally {
      this.running = false;
    }
  }
}
