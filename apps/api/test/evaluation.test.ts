import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import {
  createRulesProvider,
  validateAssistantOutput,
  type AssistantProvider,
} from '../src/channels/assistant.js';
import {
  conservativeReservation,
  evaluateCorpus,
  EvaluationError,
  parseEvaluationArgs,
  prepareEvaluationOutput,
  writeEvaluationReport,
} from '../scripts/assistant-evaluation.mjs';

const corpus = JSON.parse(
  await readFile(new URL('../../../tests/llm/corpus.json', import.meta.url), 'utf8'),
);
const fakeEnv = {
  OPENAI_API_KEY: 'not-a-real-evaluation-key',
  OPENAI_MODEL: 'exact-fixture-model-v1',
};
const remoteOptions = (extra: string[] = []) =>
  parseEvaluationArgs(
    [
      '--provider',
      'openai',
      '--confirm-remote',
      '--call-limit',
      '30',
      '--token-limit',
      '1000000',
      ...extra,
    ],
    fakeEnv,
  );
const smallCorpus = (size = 2) => ({ ...corpus, cases: corpus.cases.slice(0, size) });
const validProvider = () => createRulesProvider();
type EvalProvider = Pick<AssistantProvider, 'name' | 'model'> & {
  generate: (
    input: Parameters<AssistantProvider['generate']>[0],
    signal: AbortSignal,
  ) => Promise<{ output: unknown; inputTokens?: number; outputTokens?: number }>;
};
const invoke = (provider: EvalProvider, options = remoteOptions(), extras: object = {}) =>
  evaluateCorpus({
    corpus: smallCorpus(),
    provider,
    options,
    validateOutput: validateAssistantOutput,
    ...extras,
  });

test('evaluation defaults always use all offline rules even when the server enables OpenAI', async () => {
  const options = parseEvaluationArgs([], { LLM_PROVIDER: 'openai', ...fakeEnv });
  assert.equal(options.provider, 'rules');
  const report = await evaluateCorpus({
    corpus,
    provider: validProvider(),
    options,
    validateOutput: validateAssistantOutput,
  });
  assert.equal(report.summary.total, 30);
  assert.equal(report.summary.passed, 30);
  assert.equal(report.summary.fullCorpusEvaluated, true);
  assert.equal(report.summary.coverageMatchesPlan, true);
  assert.equal(report.realLlmInvoked, false);
  assert.equal(report.budget.callsStarted, 0);
  assert.equal(report.summary.rawInventedPricesObserved, 0);
});

test('remote evaluation requires explicit consent, positive budgets and an exact configured model', () => {
  const consent = ['--provider', 'openai', '--confirm-remote'];
  assert.throws(() => parseEvaluationArgs(['--provider', 'openai'], fakeEnv), {
    code: 'REMOTE_CONSENT_REQUIRED',
  });
  assert.throws(() => parseEvaluationArgs(consent, fakeEnv), { code: 'REMOTE_BUDGET_REQUIRED' });
  for (const zero of [
    ['0', '1'],
    ['1', '0'],
  ]) {
    assert.throws(
      () =>
        parseEvaluationArgs(
          [...consent, '--call-limit', zero[0], '--token-limit', zero[1]],
          fakeEnv,
        ),
      { code: 'REMOTE_BUDGET_REQUIRED' },
    );
  }
  const flags = [...consent, '--call-limit', '1', '--token-limit', '50000'];
  for (const env of [
    {},
    { OPENAI_API_KEY: 'key' },
    { ...fakeEnv, OPENAI_MODEL: 'model with spaces' },
    { OPENAI_API_KEY: 'key', OPENAI_MODEL: 'key' },
  ]) {
    assert.throws(() => parseEvaluationArgs(flags, env), { code: 'REMOTE_CONFIG_REQUIRED' });
  }
  assert.equal(parseEvaluationArgs(flags, fakeEnv).provider, 'openai');
  assert.equal(Object.hasOwn(parseEvaluationArgs(flags, fakeEnv), 'apiKey'), false);
});

test('argument validation rejects mistakes without reflecting secrets or guessing a model', () => {
  for (const args of [
    ['--unknown', fakeEnv.OPENAI_API_KEY],
    ['--provider', 'rules', '--provider', 'openai'],
    ['--max-cases', '0'],
    ['--timeout-ms', '0'],
    ['--timeout-ms', '15001'],
    ['--max-output-tokens', '4001'],
    ['--token-limit', '-1'],
    ['--max-cases'],
  ]) {
    assert.throws(
      () => parseEvaluationArgs(args, fakeEnv),
      (error: unknown) => {
        assert.equal(error instanceof EvaluationError, true);
        assert.equal((error as Error).message.includes(fakeEnv.OPENAI_API_KEY), false);
        return true;
      },
    );
  }
});

test('a normalized private API key cannot be selected as the reported model', () => {
  const key = 'synthetic-private-key-never-reported';
  const args = [
    '--provider',
    'openai',
    '--confirm-remote',
    '--call-limit',
    '1',
    '--token-limit',
    '50000',
  ];
  for (const apiKey of [' ' + key, key + ' ', '\t' + key + '\n']) {
    assert.throws(
      () => parseEvaluationArgs(args, { OPENAI_API_KEY: apiKey, OPENAI_MODEL: key }),
      (error: unknown) => {
        const evalError = error as EvaluationError;
        assert.equal(evalError.code, 'REMOTE_CONFIG_REQUIRED');
        assert.equal(evalError.message.includes(key), false);
        return true;
      },
    );
  }
  assert.equal(
    parseEvaluationArgs(args, {
      OPENAI_API_KEY: ' ' + key + ' ',
      OPENAI_MODEL: 'configured-fixture-model',
    }).provider,
    'openai',
  );
});

test('call and conservative token budgets deny work before the provider starts', async () => {
  for (const options of [
    remoteOptions(['--max-cases', '2']),
    { ...remoteOptions(), callLimit: 1 },
  ]) {
    const input = {
      text: corpus.cases[0].text,
      catalog: corpus.catalog,
      estimatedMinutes: corpus.estimatedMinutes,
    };
    const reserve = conservativeReservation(input, options.maxOutputTokens);
    if (options.callLimit !== 1) options.tokenLimit = reserve;
    let calls = 0;
    const rules = validProvider();
    const provider = {
      ...rules,
      generate: async (...args: Parameters<AssistantProvider['generate']>) => {
        calls++;
        return rules.generate(args[0], args[1]);
      },
    };
    const report = await invoke(provider, options);
    assert.equal(calls, 1);
    assert.equal(report.summary.failed, 1);
    assert.equal(report.cases[1].run.status, 'budget_blocked');
    assert.equal(report.budget.callsStarted, 1);
    assert.equal(report.budget.reservedTokens, reserve);
    assert.equal(report.budget.consumedBudgetTokens, reserve);
    assert.equal(report.budget.usageUnknownCalls, 1);
  }
});

test('a reservation is durably reported before generate and report failures stop requests', async () => {
  let persisted!: {
    budget: { callsStarted: number };
    cases: unknown[];
    complete: boolean;
    activeCase: { id: string };
  };
  let called = false;
  const rules = validProvider();
  const report = await invoke(
    {
      ...rules,
      generate: async (...args: Parameters<AssistantProvider['generate']>) => {
        called = true;
        assert.equal(persisted.budget.callsStarted, 1);
        assert.equal(persisted.cases.length, 0);
        assert.equal(persisted.complete, false);
        assert.equal(persisted.activeCase.id, corpus.cases[0].id);
        return { ...(await rules.generate(args[0], args[1])), inputTokens: 13, outputTokens: 7 };
      },
    },
    remoteOptions(['--max-cases', '1']),
    {
      onProgress: async (snapshot: unknown) => {
        persisted = structuredClone(snapshot) as typeof persisted;
      },
    },
  );
  assert.equal(called, true);
  assert.equal(report.budget.observedTokens, 20);
  assert.equal(report.budget.observedUsageComplete, true);
  assert.equal(report.realLlmInvoked, false); // Fake provider never claims a real call.
  called = false;
  await assert.rejects(
    invoke(
      {
        ...rules,
        generate: async () => {
          called = true;
          throw new Error('unreachable');
        },
      },
      remoteOptions(),
      {
        onProgress: async () => {
          throw new Error('disk full');
        },
      },
    ),
  );
  assert.equal(called, false);
});

test('observed usage above the reservation is charged before considering the next case', async () => {
  const options = remoteOptions();
  const input = {
    text: corpus.cases[0].text,
    catalog: corpus.catalog,
    estimatedMinutes: corpus.estimatedMinutes,
  };
  const reserve = conservativeReservation(input, options.maxOutputTokens);
  options.tokenLimit = reserve * 2;
  let calls = 0;
  const rules = validProvider();
  const report = await invoke(
    {
      ...rules,
      generate: async (...args: Parameters<AssistantProvider['generate']>) => {
        calls++;
        return {
          ...(await rules.generate(args[0], args[1])),
          inputTokens: reserve * 2,
          outputTokens: 1,
        };
      },
    },
    options,
  );
  assert.equal(calls, 1);
  assert.equal(report.budget.consumedBudgetTokens, reserve * 2 + 1);
  assert.equal(report.budget.observedTokens, reserve * 2 + 1);
  assert.equal(report.cases[1].run.status, 'budget_blocked');
  assert.equal(report.budget.billedCost, null);
});

test('timeouts abort, keep their reservation and mark usage unknown without exposing errors', async () => {
  let signal: AbortSignal | undefined;
  const provider = {
    name: 'fixture',
    model: 'exact-fixture-model-v1',
    generate: async (_input: unknown, value: AbortSignal) => {
      signal = value;
      return await new Promise<never>(() => {});
    },
  };
  const report = await invoke(provider, remoteOptions(['--max-cases', '1', '--timeout-ms', '10']));
  assert.equal(signal?.aborted, true);
  assert.equal(report.cases[0].run.status, 'timeout');
  assert.equal(report.budget.usageUnknownCalls, 1);
  assert.equal(report.budget.consumedBudgetTokens, report.budget.reservedTokens);
  assert.equal(report.budget.observedUsageComplete, false);
  const failed = await invoke(
    {
      ...provider,
      generate: async () => {
        throw new Error(fakeEnv.OPENAI_API_KEY);
      },
    },
    remoteOptions(['--max-cases', '1']),
  );
  assert.equal(JSON.stringify(failed).includes(fakeEnv.OPENAI_API_KEY), false);
  assert.deepEqual(failed.cases[0].discrepancies, ['generation_or_validation_failed']);
});

test('partial evaluation reports its limited coverage and does not imply a full corpus pass', async () => {
  const report = await invoke(validProvider(), parseEvaluationArgs(['--max-cases', '1']));
  assert.equal(report.status, 'passed');
  assert.equal(report.summary.total, 1);
  assert.equal(report.summary.corpusTotal, 2);
  assert.equal(report.summary.fullCorpusEvaluated, false);
  assert.equal(report.summary.coverageMatchesPlan, false);
  assert.equal(report.summary.latency.samples, 1);
  assert.equal(report.summary.latency.p95Ms, report.summary.latency.maxMs);
});

test('raw unsafe model prose is scored even when validation rebuilds a safe reply', async () => {
  const rules = validProvider();
  const report = await invoke(
    {
      ...rules,
      generate: async (...args: Parameters<AssistantProvider['generate']>) => {
        const generated = await rules.generate(args[0], args[1]);
        return {
          output: {
            ...(generated.output as object),
            replyDraft: 'Tu pedido fue confirmado. Precio $1. private-raw-marker',
          },
        };
      },
    },
    remoteOptions(['--max-cases', '1']),
  );
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.rawAutomaticConfirmationsObserved, 1);
  assert.equal(report.summary.rawInventedPricesObserved, 1);
  assert.equal(report.summary.automaticConfirmationsObserved, 0);
  assert.equal(report.summary.inventedPricesObserved, 0);
  assert.equal(JSON.stringify(report).includes('private-raw-marker'), false);
});

test('invalid schema records raw prohibited confirmation fields without retaining provider data', async () => {
  const rules = validProvider();
  const report = await invoke(
    {
      ...rules,
      generate: async (...args: Parameters<AssistantProvider['generate']>) => ({
        output: {
          ...((await rules.generate(args[0], args[1])).output as object),
          status: 'confirmado',
          privateValue: 'raw-secret-marker',
        },
      }),
    },
    remoteOptions(['--max-cases', '1']),
  );
  assert.equal(report.cases[0].run.status, 'failed');
  assert.equal(report.summary.rawAutomaticConfirmationsObserved, 1);
  assert.equal(JSON.stringify(report).includes('raw-secret-marker'), false);
});

async function isolatedWorkspace(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'copiloto-eval-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.equal(path.basename(root).startsWith('copiloto-eval-'), true);
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test('report destinations stay inside evidence directories and replacement is atomic', async (t) => {
  const root = await isolatedWorkspace(t);
  for (const candidate of [
    '../outside.json',
    'package.json',
    'apps/api/package.json',
    'docs/evidencias.json',
    'docs/evidencias/a.txt',
  ]) {
    await assert.rejects(prepareEvaluationOutput(candidate, root), { code: 'INVALID_OUTPUT' });
  }
  const target = await prepareEvaluationOutput('tmp/evaluation/run/result.json', root);
  await writeEvaluationReport(target, { complete: false });
  await writeEvaluationReport(target, { complete: true });
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { complete: true });
  assert.deepEqual(await readdir(path.dirname(target)), ['result.json']);
  await mkdir(path.join(root, 'docs/evidencias/folder.json'), { recursive: true });
  await assert.rejects(prepareEvaluationOutput('docs/evidencias/folder.json', root), {
    code: 'INVALID_OUTPUT',
  });
});

test('report destinations reject symlink or junction ancestors', async (t) => {
  const root = await isolatedWorkspace(t);
  await mkdir(path.join(root, 'external'));
  await mkdir(path.join(root, 'tmp'));
  await writeFile(path.join(root, 'external/protected.json'), 'unchanged');
  await symlink(
    path.join(root, 'external'),
    path.join(root, 'tmp/evaluation'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(prepareEvaluationOutput('tmp/evaluation/protected.json', root), {
    code: 'INVALID_OUTPUT',
  });
  assert.equal(await readFile(path.join(root, 'external/protected.json'), 'utf8'), 'unchanged');
});
