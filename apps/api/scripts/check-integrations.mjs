import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = new URL('../../../', import.meta.url);
const flags = [
  'CHANNELS_WORKER_ENABLED',
  'WHATSAPP_ENABLED',
  'WHATSAPP_SEND_ENABLED',
  'MARKETPLACES_WORKER_ENABLED',
  'UBER_EATS_ENABLED',
  'PEDIDOSYA_ENABLED',
];
const placeholder = /^(?:change-me|replace_|your[_ -]|example(?:\.|$)|<)/i;
const configured = (value) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !placeholder.test(value.trim()) &&
  !/[\r\n]/.test(value);
const flag = (env, key) => env[key] === 'true';
const positive = (value, maximum) =>
  /^\d+$/.test(value ?? '') &&
  Number.isSafeInteger(Number(value)) &&
  Number(value) > 0 &&
  Number(value) <= maximum;

export function integrationConfiguration(env = {}) {
  const invalidFlags = flags.filter(
    (key) => env[key] !== undefined && !['true', 'false'].includes(env[key]),
  );
  const component = (name, keys, enabled, workerEnabled) => ({
    name,
    enabled,
    workerEnabled,
    configured: keys.every((key) => configured(env[key])),
    missingKeys: keys.filter((key) => !configured(env[key])),
    realEndToEndVerified: false,
  });
  const whatsapp = component(
    'whatsapp',
    [
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VERIFY_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_GRAPH_VERSION',
    ],
    flag(env, 'WHATSAPP_ENABLED') && flag(env, 'WHATSAPP_SEND_ENABLED'),
    flag(env, 'CHANNELS_WORKER_ENABLED'),
  );
  const uber = component(
    'uber_eats',
    ['UBER_EATS_CLIENT_ID', 'UBER_EATS_CLIENT_SECRET', 'UBER_EATS_STORE_ID'],
    flag(env, 'UBER_EATS_ENABLED'),
    flag(env, 'MARKETPLACES_WORKER_ENABLED'),
  );
  uber.environment =
    env.UBER_EATS_ENVIRONMENT === undefined || env.UBER_EATS_ENVIRONMENT === 'sandbox'
      ? 'sandbox'
      : env.UBER_EATS_ENVIRONMENT === 'production'
        ? 'production'
        : 'invalid';
  const pedidosya = component(
    'pedidosya',
    ['PEDIDOSYA_USERNAME', 'PEDIDOSYA_PASSWORD', 'PEDIDOSYA_WEBHOOK_SECRET', 'PEDIDOSYA_REMOTE_ID'],
    flag(env, 'PEDIDOSYA_ENABLED'),
    flag(env, 'MARKETPLACES_WORKER_ENABLED'),
  );
  const peOrigin =
    env.PEDIDOSYA_API_ORIGIN ?? 'https://integration-middleware.stg.restaurant-partners.com';
  try {
    const url = new URL(peOrigin);
    pedidosya.officialOriginConfigured =
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      /^integration-middleware\.(?:stg|[a-z]{2,12})\.restaurant-partners\.com$/.test(url.hostname);
    pedidosya.environment = url.hostname.includes('.stg.') ? 'sandbox' : 'production';
  } catch {
    pedidosya.officialOriginConfigured = false;
    pedidosya.environment = 'invalid';
  }
  pedidosya.configured &&= pedidosya.officialOriginConfigured;
  const provider =
    env.LLM_PROVIDER === undefined || env.LLM_PROVIDER === 'rules'
      ? 'rules'
      : env.LLM_PROVIDER === 'openai'
        ? 'openai'
        : 'invalid';
  const llm = {
    provider,
    modelConfigured: configured(env.OPENAI_MODEL),
    keyConfigured: configured(env.OPENAI_API_KEY),
    callBudgetConfigured: positive(env.LLM_DAILY_CALL_LIMIT, 10000),
    tokenBudgetConfigured: positive(env.LLM_DAILY_TOKEN_LIMIT, 10000000),
    realEvaluationVerified: false,
  };
  llm.externalConfigured =
    provider === 'openai' &&
    llm.modelConfigured &&
    llm.keyConfigured &&
    llm.callBudgetConfigured &&
    llm.tokenBudgetConfigured;
  const domain = env.COPILOTO_DOMAIN;
  const deploymentConfigured =
    configured(domain) &&
    !/(?:^|\.)example\.(?:com|org|net)$/i.test(domain ?? '') &&
    !/[\s/:?#@]/.test(domain ?? '');
  const channels = [whatsapp, uber, pedidosya];
  const blockers = channels.flatMap((channel) => [
    ...channel.missingKeys.map((key) => ({
      component: channel.name,
      code: 'MISSING_CONFIGURATION',
      key,
    })),
    ...(!channel.enabled ? [{ component: channel.name, code: 'CHANNEL_DISABLED' }] : []),
    ...(!channel.workerEnabled ? [{ component: channel.name, code: 'WORKER_DISABLED' }] : []),
  ]);
  if (uber.environment === 'invalid')
    blockers.push({
      component: 'uber_eats',
      code: 'INVALID_ENVIRONMENT',
      key: 'UBER_EATS_ENVIRONMENT',
    });
  if (!pedidosya.officialOriginConfigured)
    blockers.push({
      component: 'pedidosya',
      code: 'INVALID_OFFICIAL_ORIGIN',
      key: 'PEDIDOSYA_API_ORIGIN',
    });
  for (const key of invalidFlags)
    blockers.push({ component: 'configuration', code: 'INVALID_BOOLEAN', key });
  if (provider === 'invalid')
    blockers.push({ component: 'llm', code: 'INVALID_PROVIDER', key: 'LLM_PROVIDER' });
  if (provider === 'openai' && !llm.externalConfigured)
    blockers.push({ component: 'llm', code: 'REMOTE_EVALUATION_NOT_CONFIGURED' });
  if (!deploymentConfigured)
    blockers.push({
      component: 'deployment',
      code: 'PUBLIC_HOST_NOT_CONFIGURED',
      key: 'COPILOTO_DOMAIN',
    });
  return {
    channels,
    llm,
    deployment: { domainConfigured: deploymentConfigured },
    configurationIssues: blockers,
  };
}

export function isPublicAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)))) ||
      (a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (version === 6) {
    const normalized = new URL(`https://[${address}]`).hostname.slice(1, -1);
    // Public unicast only, excluding documentation and transition ranges.
    // Private/link-local/mapped-v4 addresses never reach the network probe.
    const second = Number.parseInt(normalized.split(':')[1] || '0', 16);
    return (
      /^[23][0-9a-f]{0,3}:/.test(normalized) &&
      !/^(?:2001:db8:|2002:|3fff:)/.test(normalized) &&
      !(normalized.startsWith('2001:') && second < 0x200)
    );
  }
  return false;
}

export function readinessUrl(value, kind) {
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/' ||
      !['public', 'local'].includes(kind)
    )
      throw new Error();
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (kind === 'public') {
      if (
        url.protocol !== 'https:' ||
        (isIP(host) && !isPublicAddress(host)) ||
        /^(?:localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)
      )
        throw new Error();
    } else if (
      !['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '::1'].includes(host)
    )
      throw new Error();
    return new URL('/ready', url);
  } catch {
    throw new Error('La URL de comprobación no es un origen permitido.');
  }
}

// A public check pins DNS to already validated addresses; redirects are never
// followed and neither a staff session nor provider credential is sent.
export async function checkReadiness(value, kind, { resolve = lookup, requestImpl } = {}) {
  const url = readinessUrl(value, kind);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolve(host, { all: true, verbatim: true });
  if (
    !addresses.length ||
    (kind === 'public' && addresses.some((item) => !isPublicAddress(item.address))) ||
    (kind === 'local' && addresses.some((item) => !['127.0.0.1', '::1'].includes(item.address)))
  )
    throw new Error('El destino no corresponde al tipo de comprobación autorizado.');
  const selected = addresses.find((item) => item.family === 4) ?? addresses[0];
  const networkRequest = requestImpl ?? (url.protocol === 'https:' ? https.request : http.request);
  return new Promise((resolveResult) => {
    let finished = false;
    const finish = (result) => {
      if (!finished) {
        finished = true;
        resolveResult(result);
      }
    };
    const request = networkRequest(
      url,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        lookup: (_hostname, options, callback) => {
          if (options?.all)
            callback(null, [{ address: selected.address, family: selected.family }]);
          else callback(null, selected.address, selected.family);
        },
      },
      (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400) {
          response.resume();
          finish({ attempted: true, status: 'redirect_rejected', ready: false });
          return;
        }
        let size = 0;
        const chunks = [];
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > 65536) {
            request.destroy();
            finish({ attempted: true, status: 'response_rejected', ready: false });
          } else chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const ready =
              response.statusCode === 200 &&
              body.status === 'ready' &&
              body.database === 'connected';
            finish({
              attempted: true,
              status: ready ? 'endpoint_ready' : 'endpoint_not_ready',
              httpStatus: response.statusCode,
              ready,
            });
          } catch {
            finish({ attempted: true, status: 'response_rejected', ready: false });
          }
        });
        response.on('error', () =>
          finish({ attempted: true, status: 'unavailable', ready: false }),
        );
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      finish({ attempted: true, status: 'timeout', ready: false });
    }, 10000);
    timer.unref?.();
    request.on('close', () => clearTimeout(timer));
    request.on('error', () => finish({ attempted: true, status: 'unavailable', ready: false }));
    request.end();
  });
}

export function preflightArguments(args) {
  const result = { loadEnvironment: true };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--no-env') result.loadEnvironment = false;
    else if (arg === '--public-url' || arg === '--local-url') {
      if (!args[index + 1] || args[index + 1].startsWith('--') || result.probe)
        throw new Error('Indica un único origen de comprobación.');
      const kind = arg === '--public-url' ? 'public' : 'local';
      readinessUrl(args[index + 1], kind);
      result.probe = { kind, url: args[++index] };
    } else throw new Error('Opción de comprobación no reconocida.');
  }
  return result;
}

export async function integrationPreflight(env, options = {}, probe = checkReadiness) {
  const report = {
    kind: 'integration_activation_preflight',
    formatVersion: 1,
    checkedAt: new Date().toISOString(),
    status: 'pending_external_validation',
    ...integrationConfiguration(env),
    endpoint: { attempted: false, ready: false, status: 'not_requested' },
    providerTrafficSent: false,
    realEndToEndVerified: false,
    productionReady: false,
    requiredEvidence: [
      'whatsapp_signed_reception_and_reply',
      'uber_originated_order_and_commercial_state',
      'pedidosya_originated_order_and_commercial_state',
      'provider_cancellations_and_recovery',
      'operator_pilot_and_baseline',
    ],
    note: 'Configurado o /ready accesible no acredita un pedido recibido, permisos concedidos, envío externo ni piloto. No se envían pedidos ni credenciales.',
  };
  if (options.probe) {
    try {
      report.endpoint = await probe(options.probe.url, options.probe.kind);
    } catch {
      report.endpoint = {
        attempted: true,
        ready: false,
        status: 'destination_rejected_or_unavailable',
      };
    }
  }
  return report;
}

export async function main(args = process.argv.slice(2)) {
  try {
    const options = preflightArguments(args);
    if (options.loadEnvironment) {
      const { config } = await import('dotenv');
      config({ path: fileURLToPath(new URL('.env', root)), quiet: true });
    }
    const report = await integrationPreflight(process.env, options);
    console.log(JSON.stringify(report, null, 2));
    // A successful preflight can never substitute evidence of external tests.
    process.exitCode = 2;
  } catch {
    console.error(
      'No se pudo completar la comprobación. Revisa las opciones y la configuración privada.',
    );
    process.exitCode = 1;
  }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await main();
