import test from 'node:test';
import assert from 'node:assert/strict';
import { localDatabaseUrl, validateDemoConfiguration, childEnvironment, fixedEnvironment } from './demo-lib.mjs';

const configuration = () => ({ DEMO_PROFILE: 'copiloto_simulador_v1',
  DATABASE_URL: 'postgresql://demo:synthetic@127.0.0.1:55432/copiloto_simulador_demo', ...fixedEnvironment,
  ...Object.fromEntries([['ATTENTION', 'demo_atencion'], ['KITCHEN', 'demo_cocina'], ['ADMIN', 'demo_admin']].flatMap(([prefix, username]) =>
    [[`DEMO_${prefix}_USERNAME`, username], [`DEMO_${prefix}_PASSWORD`, 'a'.repeat(48)]])) });

test('demo guard refuses remote, operational, query and unexpected port connections', () => {
  for (const url of ['postgresql://u:p@example.com:55432/copiloto_simulador_demo',
    'postgresql://u:p@127.0.0.1:55432/copiloto_dev', 'postgresql://u:p@127.0.0.1:5432/copiloto_simulador_demo',
    'postgresql://u:p@127.0.0.1:55432/copiloto_simulador_demo?options=unsafe']) assert.throws(() => localDatabaseUrl(url, true));
  assert.equal(localDatabaseUrl(configuration().DATABASE_URL, true).pathname, '/copiloto_simulador_demo');
});
test('demo profile refuses provider activation and foreign variables', () => {
  for (const changed of [{ WHATSAPP_ENABLED: 'true' }, { WHATSAPP_SEND_ENABLED: 'true' }, { LLM_PROVIDER: 'openai' },
    { LLM_DAILY_CALL_LIMIT: '1' }, { NODE_OPTIONS: '--require unsafe' }, { API_PORT: '3001' }])
    assert.throws(() => validateDemoConfiguration({ ...configuration(), ...changed }));
});
test('child environment preserves only fixed demo identity and empties provider credentials', () => {
  const result = childEnvironment(configuration());
  assert.equal(result.API_PORT, '3002'); assert.equal(result.LLM_PROVIDER, 'rules');
  assert.equal(result.OPENAI_API_KEY, ''); assert.equal(result.ADMIN_DATABASE_URL, '');
  assert.equal(result.WHATSAPP_SEND_ENABLED, 'false');
});
