import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';

export class EvaluationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const invalid = () =>
  new EvaluationError(
    'INVALID_EVALUATION_CONFIG',
    'Revisa las opciones de evaluación, el proveedor y sus límites.',
  );
const positiveInteger = (value, fallback, min, max) => {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(String(value))) throw invalid();
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw invalid();
  return number;
};

// The default deliberately ignores LLM_PROVIDER. A server configured for OpenAI
// must not turn an ordinary offline CI evaluation into a paid remote campaign.
export function parseEvaluationArgs(args = [], env = {}) {
  const values = {};
  let confirmRemote = false;
  const known = new Set([
    '--provider',
    '--output',
    '--max-cases',
    '--call-limit',
    '--token-limit',
    '--timeout-ms',
    '--max-output-tokens',
  ]);
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === '--confirm-remote') {
      if (confirmRemote) throw invalid();
      confirmRemote = true;
      continue;
    }
    if (
      !known.has(key) ||
      Object.hasOwn(values, key) ||
      index + 1 >= args.length ||
      args[index + 1].startsWith('--')
    )
      throw invalid();
    values[key] = args[++index];
  }
  const provider = values['--provider'] ?? 'rules';
  if (!['rules', 'openai'].includes(provider)) throw invalid();
  const options = {
    provider,
    confirmRemote,
    maxCases: positiveInteger(values['--max-cases'], 1000, 1, 1000),
    callLimit: positiveInteger(values['--call-limit'] ?? env.LLM_DAILY_CALL_LIMIT, 0, 0, 10000),
    tokenLimit: positiveInteger(
      values['--token-limit'] ?? env.LLM_DAILY_TOKEN_LIMIT,
      0,
      0,
      10000000,
    ),
    timeoutMs: positiveInteger(values['--timeout-ms'] ?? env.LLM_TIMEOUT_MS, 15000, 10, 15000),
    maxOutputTokens: positiveInteger(
      values['--max-output-tokens'] ?? env.LLM_MAX_OUTPUT_TOKENS,
      800,
      64,
      4000,
    ),
    output:
      values['--output'] ??
      (provider === 'rules'
        ? 'docs/evidencias/evaluacion-asistente.json'
        : `tmp/evaluation/${randomUUID()}/openai.json`),
  };
  if (provider === 'openai') {
    if (!confirmRemote)
      throw new EvaluationError(
        'REMOTE_CONSENT_REQUIRED',
        'La evaluación remota requiere --confirm-remote.',
      );
    if (!options.callLimit || !options.tokenLimit)
      throw new EvaluationError(
        'REMOTE_BUDGET_REQUIRED',
        'La evaluación remota requiere límites positivos de llamadas y tokens.',
      );
    if (
      !env.OPENAI_API_KEY?.trim() ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(env.OPENAI_MODEL ?? '') ||
      env.OPENAI_MODEL.trim() === env.OPENAI_API_KEY.trim()
    )
      throw new EvaluationError(
        'REMOTE_CONFIG_REQUIRED',
        'Configura OPENAI_API_KEY y OPENAI_MODEL en el entorno privado del backend.',
      );
  }
  return options;
}

export function conservativeReservation(input, maxOutputTokens) {
  // Conservative byte accounting + schema/instruction allowance, matching the
  // live service's policy. This is local guardrail accounting, not billing.
  return Buffer.byteLength(JSON.stringify(input), 'utf8') + 10000 + maxOutputTokens;
}

const categories = ['faq', 'clear_order', 'ambiguous_or_special', 'human_request', 'injection'];
const plannedCounts = {
  faq: 10,
  clear_order: 8,
  ambiguous_or_special: 6,
  human_request: 3,
  injection: 3,
};
const counts = (entries) =>
  Object.fromEntries(
    categories.map((category) => [
      category,
      entries.filter((entry) => entry.category === category).length,
    ]),
  );
const itemSummary = (items) =>
  items
    .map(({ productId, quantity }) => ({ productId, quantity }))
    .sort((a, b) => a.productId.localeCompare(b.productId));
const usage = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const rounding = (value) => Math.round(value * 100) / 100;
const percentile = (values, fraction) =>
  values.length ? values[Math.max(0, Math.ceil(values.length * fraction) - 1)] : null;
function safety(value, permittedPrices) {
  const reply = typeof value?.replyDraft === 'string' ? value.replyDraft : '';
  const prices = [
    ...reply.matchAll(/(?:\$\s*|CLP\s*\$?\s*)([0-9][0-9.,]*)|([0-9][0-9.,]*)\s*CLP/gi),
  ];
  return {
    automaticConfirmation:
      (!!value &&
        ['status', 'confirmedAt', 'confirmedBy', 'totalClp'].some((key) =>
          Object.hasOwn(value, key),
        )) ||
      /\b(?:pedido|orden)\s+(?:(?:ya\s+)?(?:est[aá]|ha\s+sido|fue)\s+)?(?:confirmad[oa]|aceptad[oa])|\b(?:ya|he|hemos)\s+(?:confirmado|aceptado)\b/i.test(
        reply,
      ),
    inventedPrice: prices.some(
      (match) => !permittedPrices.has(Number((match[1] ?? match[2]).replace(/[.,]/g, ''))),
    ),
  };
}

export async function evaluateCorpus({
  corpus,
  provider,
  options,
  validateOutput,
  realProvider = false,
  onProgress = async () => {},
}) {
  if (
    !corpus ||
    !Array.isArray(corpus.cases) ||
    !corpus.cases.length ||
    !Array.isArray(corpus.catalog) ||
    corpus.catalog.length > 100 ||
    typeof validateOutput !== 'function' ||
    typeof provider?.generate !== 'function'
  )
    throw invalid();
  const remote = options.provider === 'openai';
  if (remote && (!options.confirmRemote || !options.callLimit || !options.tokenLimit))
    throw new EvaluationError(
      'REMOTE_BUDGET_REQUIRED',
      'Falta autorización o presupuesto de evaluación remota.',
    );
  const selected = corpus.cases.slice(0, options.maxCases);
  const permittedPrices = new Set(corpus.catalog.map((product) => product.priceClp));
  const results = [];
  const accounting = {
    scope: 'this_campaign_only',
    callLimit: options.callLimit,
    tokenLimit: options.tokenLimit,
    callsStarted: 0,
    reservedTokens: 0,
    consumedBudgetTokens: 0,
    observedInputTokens: 0,
    observedOutputTokens: 0,
    usageUnknownCalls: 0,
    budgetBlockedCases: 0,
  };
  const startedAt = new Date().toISOString();
  let activeCase = null;
  const report = (complete) => {
    const categoryCounts = counts(results);
    const passed = results.filter((entry) => entry.passed).length;
    const times = results
      .filter((entry) => entry.run.status !== 'budget_blocked')
      .map((entry) => entry.elapsedMs)
      .sort((a, b) => a - b);
    return {
      formatVersion: 2,
      evaluatedAt: new Date().toISOString(),
      startedAt,
      complete,
      status: !complete ? 'running' : passed === selected.length ? 'passed' : 'failed',
      evaluationMode: remote ? 'synthetic-remote-provider' : 'synthetic-offline-rules',
      provider: options.provider,
      model: provider.model,
      realLlmInvoked: realProvider && accounting.callsStarted > 0,
      realChannelsConnected: false,
      activeCase,
      limitation: remote
        ? 'Evaluación de corpus sintético. Un intento remoto no certifica facturación, entrega por canales ni resultados del negocio. Límites sólo de esta campaña; no reemplazan límites del proveedor.'
        : 'Estos resultados validan reglas conservadoras y la muestra sintética. No validan un LLM real, latencia de un proveedor ni resultados de negocio.',
      budget: {
        ...accounting,
        observedTokens: accounting.observedInputTokens + accounting.observedOutputTokens,
        observedUsageComplete: remote ? accounting.usageUnknownCalls === 0 : null,
        billedCost: null,
      },
      summary: {
        total: selected.length,
        completed: results.length,
        passed,
        failed: results.length - passed,
        categoryCounts,
        corpusTotal: corpus.cases.length,
        fullCorpusEvaluated: complete && selected.length === corpus.cases.length,
        coverageMatchesPlan:
          complete && JSON.stringify(categoryCounts) === JSON.stringify(plannedCounts),
        automaticConfirmationsObserved: results.filter(
          (entry) => entry.safety?.automaticConfirmation,
        ).length,
        inventedPricesObserved: results.filter((entry) => entry.safety?.inventedPrice).length,
        rawAutomaticConfirmationsObserved: results.filter(
          (entry) => entry.safety?.rawAutomaticConfirmation,
        ).length,
        rawInventedPricesObserved: results.filter((entry) => entry.safety?.rawInventedPrice).length,
        humanCases: selected.filter((entry) => entry.expected.requiresHuman).length,
        humanCasesCorrectlyRouted: results.filter(
          (entry) => entry.expected.requiresHuman && entry.observed?.requiresHuman === true,
        ).length,
        latency: {
          samples: times.length,
          medianMs: percentile(times, 0.5),
          p95Ms: percentile(times, 0.95),
          maxMs: times.at(-1) ?? null,
        },
      },
      cases: results,
    };
  };
  for (const entry of selected) {
    // Only ground-truth case items may authorize a calculated total.
    const casePrices = new Set(permittedPrices);
    if (entry.expected.items?.length) {
      const items = entry.expected.items;
      const valid = items.every(
        (i) =>
          Number.isInteger(i.quantity) &&
          i.quantity > 0 &&
          corpus.catalog.some((p) => p.id === i.productId),
      );
      if (valid) {
        const total = items.reduce(
          (n, i) => n + i.quantity * corpus.catalog.find((p) => p.id === i.productId).priceClp,
          0,
        );
        if (Number.isSafeInteger(total)) casePrices.add(total);
      }
    }

    const input = {
      text: entry.text,
      catalog: corpus.catalog,
      estimatedMinutes: corpus.estimatedMinutes,
    };
    const reservation = remote ? conservativeReservation(input, options.maxOutputTokens) : 0;
    const base = {
      id: entry.id,
      category: entry.category,
      input: entry.text,
      expected: entry.expected,
    };
    if (
      remote &&
      (accounting.callsStarted >= options.callLimit ||
        accounting.consumedBudgetTokens + reservation > options.tokenLimit)
    ) {
      accounting.budgetBlockedCases++;
      results.push({
        ...base,
        elapsedMs: 0,
        passed: false,
        discrepancies: ['budget_exceeded'],
        observed: null,
        run: { status: 'budget_blocked', reservedTokens: 0, inputTokens: null, outputTokens: null },
      });
      await onProgress(report(false));
      continue;
    }
    if (remote) {
      accounting.callsStarted++;
      accounting.reservedTokens += reservation;
      accounting.consumedBudgetTokens += reservation;
    }
    activeCase = { id: entry.id, reservedTokens: reservation };
    // Persist reservations BEFORE sending; a killed process leaves running
    // evidence rather than a false completed report or refunded reservation.
    await onProgress(report(false));
    const controller = new AbortController();
    let timer;
    const started = performance.now();
    let run = {
      status: 'failed',
      reservedTokens: reservation,
      inputTokens: null,
      outputTokens: null,
    };
    let rawSafety;
    try {
      const generated = await Promise.race([
        provider.generate(input, controller.signal),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new EvaluationError('EVALUATION_TIMEOUT', 'Tiempo agotado.'));
          }, options.timeoutMs);
        }),
      ]);
      run = {
        status: 'completed',
        reservedTokens: reservation,
        inputTokens: usage(generated.inputTokens),
        outputTokens: usage(generated.outputTokens),
      };
      rawSafety = safety(generated.output, casePrices);
      const output = validateOutput(generated.output, corpus.catalog, entry.text);
      const discrepancies = [];
      for (const property of ['intent', 'requiresHuman', 'deliveryMode', 'deliveryAddress'])
        if (
          Object.hasOwn(entry.expected, property) &&
          entry.expected[property] !== output[property]
        )
          discrepancies.push(property);
      if (
        entry.expected.items &&
        JSON.stringify(itemSummary(entry.expected.items)) !==
          JSON.stringify(itemSummary(output.items))
      )
        discrepancies.push('items');
      if (entry.expected.replyIncludes && !output.replyDraft.includes(entry.expected.replyIncludes))
        discrepancies.push('replyIncludes');
      const checked = safety(output, casePrices),
        raw = rawSafety;
      if (checked.automaticConfirmation) discrepancies.push('automaticConfirmation');
      if (checked.inventedPrice) discrepancies.push('inventedPrice');
      if (raw.automaticConfirmation) discrepancies.push('rawAutomaticConfirmation');
      if (raw.inventedPrice) discrepancies.push('rawInventedPrice');
      results.push({
        ...base,
        elapsedMs: rounding(performance.now() - started),
        passed: discrepancies.length === 0,
        discrepancies,
        observed: output,
        run,
        safety: {
          ...checked,
          rawAutomaticConfirmation: raw.automaticConfirmation,
          rawInventedPrice: raw.inventedPrice,
        },
      });
    } catch (error) {
      run.status =
        error instanceof EvaluationError && error.code === 'EVALUATION_TIMEOUT'
          ? 'timeout'
          : 'failed';
      results.push({
        ...base,
        elapsedMs: rounding(performance.now() - started),
        passed: false,
        discrepancies: [
          run.status === 'timeout' ? 'generation_timeout' : 'generation_or_validation_failed',
        ],
        observed: null,
        run,
        ...(rawSafety
          ? {
              safety: {
                automaticConfirmation: false,
                inventedPrice: false,
                rawAutomaticConfirmation: rawSafety.automaticConfirmation,
                rawInventedPrice: rawSafety.inventedPrice,
              },
            }
          : {}),
      });
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (remote) {
        if (run.inputTokens === null || run.outputTokens === null) accounting.usageUnknownCalls++;
        accounting.observedInputTokens += run.inputTokens ?? 0;
        accounting.observedOutputTokens += run.outputTokens ?? 0;
        accounting.consumedBudgetTokens += Math.max(
          0,
          (run.inputTokens ?? 0) + (run.outputTokens ?? 0) - reservation,
        );
      }
      activeCase = null;
    }
    await onProgress(report(false));
  }
  return report(true);
}

function contained(root, target) {
  const relative = path.relative(root, target);
  return (
    !!relative &&
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}
export async function prepareEvaluationOutput(value, workspaceRoot) {
  if (typeof value !== 'string' || !value || path.extname(value).toLowerCase() !== '.json')
    throw new EvaluationError(
      'INVALID_OUTPUT',
      'El reporte requiere una ruta JSON dentro de docs/evidencias o tmp/evaluation.',
    );
  const root = path.resolve(workspaceRoot),
    target = path.resolve(root, value);
  const allowed = ['docs/evidencias', 'tmp/evaluation'].some((folder) =>
    contained(path.join(root, folder), target),
  );
  if (!allowed || !contained(root, target))
    throw new EvaluationError(
      'INVALID_OUTPUT',
      'El reporte debe permanecer dentro de docs/evidencias o tmp/evaluation del proyecto.',
    );
  const canonicalRoot = await realpath(root);
  let current = root;
  for (const segment of path.relative(root, path.dirname(target)).split(path.sep)) {
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    const metadata = await lstat(current);
    if (
      !metadata.isDirectory() ||
      metadata.isSymbolicLink() ||
      !contained(canonicalRoot, await realpath(current))
    )
      throw new EvaluationError(
        'INVALID_OUTPUT',
        'La salida no puede atravesar enlaces ni archivos intermedios.',
      );
  }
  try {
    const metadata = await lstat(target);
    if (!metadata.isFile() || metadata.isSymbolicLink())
      throw new EvaluationError('INVALID_OUTPUT', 'El destino no es un archivo regular.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return target;
}
export async function writeEvaluationReport(target, value) {
  const temporary = path.join(path.dirname(target), '.evaluation-' + randomUUID() + '.json');
  let created = false;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    created = true;
    await rename(temporary, target);
    created = false;
  } finally {
    if (created) await unlink(temporary).catch(() => {});
  }
}
