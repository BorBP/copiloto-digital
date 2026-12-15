export interface ChannelConfig {
  workerEnabled: boolean;
  llmProvider: 'rules' | 'openai';
  openaiApiKey?: string;
  openaiModel?: string;
  llmTimeoutMs: number;
  maxOutputTokens: number;
  dailyCallLimit: number;
  dailyTokenLimit: number;
  whatsappEnabled: boolean;
  whatsappSendEnabled: boolean;
  whatsappVerifyToken?: string;
  whatsappAppSecret?: string;
  whatsappPhoneNumberId?: string;
  whatsappAccessToken?: string;
  whatsappGraphVersion?: string;
}

export function readChannelConfig(env: NodeJS.ProcessEnv = process.env): ChannelConfig {
  const flag = (key: string) => {
    if (env[key] !== undefined && !['true', 'false'].includes(env[key]!))
      throw new Error(`${key} debe ser true o false.`);
    return env[key] === 'true';
  };
  const number = (key: string, fallback: number, min: number, max: number) => {
    const value = env[key] === undefined ? fallback : Number(env[key]);
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw new Error(`${key} está fuera de rango.`);
    return value;
  };
  const provider = env['LLM_PROVIDER'] ?? 'rules';
  if (!['rules', 'openai'].includes(provider))
    throw new Error('LLM_PROVIDER debe ser rules u openai.');
  return {
    workerEnabled: flag('CHANNELS_WORKER_ENABLED'),
    llmProvider: provider as 'rules' | 'openai',
    openaiApiKey: env['OPENAI_API_KEY'],
    openaiModel: env['OPENAI_MODEL'],
    llmTimeoutMs: number('LLM_TIMEOUT_MS', 15000, 10, 15000),
    maxOutputTokens: number('LLM_MAX_OUTPUT_TOKENS', 800, 64, 4000),
    dailyCallLimit: number('LLM_DAILY_CALL_LIMIT', 0, 0, 10000),
    dailyTokenLimit: number('LLM_DAILY_TOKEN_LIMIT', 0, 0, 10000000),
    whatsappEnabled: flag('WHATSAPP_ENABLED'),
    whatsappSendEnabled: flag('WHATSAPP_SEND_ENABLED'),
    whatsappVerifyToken: env['WHATSAPP_VERIFY_TOKEN'],
    whatsappAppSecret: env['WHATSAPP_APP_SECRET'],
    whatsappPhoneNumberId: env['WHATSAPP_PHONE_NUMBER_ID'],
    whatsappAccessToken: env['WHATSAPP_ACCESS_TOKEN'],
    whatsappGraphVersion: env['WHATSAPP_GRAPH_VERSION'],
  };
}
