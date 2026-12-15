import { readFile } from 'node:fs/promises';

// Credentials come from environment, never CLI arguments or a committed file.
const base = new URL(process.env.COPILOTO_API_URL ?? 'http://127.0.0.1:3001');
if (
  base.protocol !== 'https:' &&
  !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))
)
  throw new Error('Usa HTTPS o una API local para el simulador.');
if (base.username || base.password || base.pathname !== '/' || base.search || base.hash)
  throw new Error('La URL debe indicar solo el origen.');
async function request(route, method, body, token) {
  const response = await fetch(new URL(route, base), {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = response.status === 204 ? null : await response.json();
  if (!response.ok)
    throw new Error(
      `Operación rechazada: HTTP ${response.status}, ${/^[A-Z_]+$/.test(result?.code) ? result.code : 'ERROR'}.`,
    );
  return result;
}
let token;
try {
  const filename = process.argv[2];
  if (!filename || !process.env.COPILOTO_USERNAME || !process.env.COPILOTO_PASSWORD)
    throw new Error('Define COPILOTO_USERNAME, COPILOTO_PASSWORD y la ruta al evento JSON.');
  const raw = await readFile(filename, 'utf8');
  if (Buffer.byteLength(raw) > 64000) throw new Error('El evento de prueba es demasiado grande.');
  const event = JSON.parse(raw);
  if (!['simulated', 'manual'].includes(event.mode))
    throw new Error('El simulador admite únicamente simulated o manual.');
  token = (
    await request('/auth/login', 'POST', {
      username: process.env.COPILOTO_USERNAME,
      password: process.env.COPILOTO_PASSWORD,
    })
  ).token;
  const accepted = await request('/channels/simulate', 'POST', event, token);
  const processed = await request(
    `/channels/events/${accepted.event.id}/process`,
    'POST',
    {},
    token,
  );
  let outgoing = await request(
    `/conversations/${processed.conversationId}/outbound`,
    'GET',
    undefined,
    token,
  );
  if (process.argv.includes('--dispatch-simulation') && event.mode === 'simulated') {
    for (const item of outgoing.filter(
      (item) =>
        item.eventId === processed.id && item.status === 'pending' && item.mode === 'simulated',
    ))
      await request(`/channels/outbound/${item.id}/dispatch`, 'POST', {}, token);
    outgoing = await request(
      `/conversations/${processed.conversationId}/outbound`,
      'GET',
      undefined,
      token,
    );
  }
  console.log(
    JSON.stringify(
      {
        eventId: processed.id,
        status: processed.status,
        mode: event.mode,
        conversationId: processed.conversationId,
        orderId: processed.orderId,
        reason: processed.reason,
        responses: outgoing
          .filter((item) => item.eventId === processed.id)
          .map((item) => ({ id: item.id, status: item.status })),
      },
      null,
      2,
    ),
  );
} catch (error) {
  const safe =
    error instanceof Error && /^(Define |El |La |Usa |Operación rechazada)/.test(error.message)
      ? error.message
      : 'No se pudo completar la simulación.';
  console.error(safe);
  process.exitCode = 1;
} finally {
  if (token) {
    try {
      await request('/auth/logout', 'POST', undefined, token);
    } catch {
      /* Ignora fallos al cerrar sesión durante limpieza. */
    }
  }
}
