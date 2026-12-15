import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import {
  EvaluationError,
  evaluateCorpus,
  parseEvaluationArgs,
  prepareEvaluationOutput,
  writeEvaluationReport,
} from './assistant-evaluation.mjs';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));

export async function main(args = process.argv.slice(2)) {
  config({ path: path.join(workspaceRoot, '.env'), quiet: true });
  const options = parseEvaluationArgs(args, process.env);
  // Validate the destination before creating a provider or starting any request.
  const target = await prepareEvaluationOutput(options.output, workspaceRoot);
  const corpus = JSON.parse(
    await readFile(path.join(workspaceRoot, 'tests/llm/corpus.json'), 'utf8'),
  );
  // Reuse the production provider, endpoint, structured schema and prompt.
  const { createRulesProvider, createOpenAIProvider, validateAssistantOutput } =
    await import('../dist/channels/assistant.js');
  const remote = options.provider === 'openai';
  const provider = remote
    ? createOpenAIProvider({
        apiKey: process.env.OPENAI_API_KEY,
        model: process.env.OPENAI_MODEL,
        maxOutputTokens: options.maxOutputTokens,
      })
    : createRulesProvider();
  const report = await evaluateCorpus({
    corpus,
    provider,
    options,
    validateOutput: validateAssistantOutput,
    realProvider: remote,
    onProgress: (snapshot) => writeEvaluationReport(target, snapshot),
  });
  await writeEvaluationReport(target, report);
  console.log(
    `Evaluación sintética ${remote ? 'remota' : 'offline'}: ${report.summary.passed}/${report.summary.total} casos (${options.provider}).`,
  );
  if (!remote) console.log('No se invocó ningún LLM real.');
  console.log(`Reporte: ${target}`);
  if (
    report.summary.failed > 0 ||
    ((!args.includes('--max-cases') || report.summary.fullCorpusEvaluated) &&
      !report.summary.coverageMatchesPlan)
  )
    process.exitCode = 1;
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    // Do not expose provider bodies, exception messages or environment values.
    console.error(
      error instanceof EvaluationError
        ? error.message
        : 'No se pudo completar la evaluación. Revisa la compilación y la configuración local.',
    );
    process.exitCode = 1;
  }
}
