export interface MarketplaceConfig {
  uber: {
    enabled: boolean;
    environment: 'sandbox' | 'production';
    clientId?: string;
    clientSecret?: string;
    storeId?: string;
  };
  pedidosya: {
    enabled: boolean;
    apiOrigin: string;
    username?: string;
    password?: string;
    webhookSecret?: string;
    remoteId?: string;
    currency: string;
  };
}

// Only configured backend credentials, never renderer variables. All transport
// entry points also validate the complete configuration before touching HTTP.
export function readMarketplaceConfig(
  env: Record<string, string | undefined> = process.env,
): MarketplaceConfig {
  return {
    uber: {
      enabled: env['UBER_EATS_ENABLED'] === 'true',
      environment: env['UBER_EATS_ENVIRONMENT'] === 'production' ? 'production' : 'sandbox',
      clientId: env['UBER_EATS_CLIENT_ID'],
      clientSecret: env['UBER_EATS_CLIENT_SECRET'],
      storeId: env['UBER_EATS_STORE_ID'],
    },
    pedidosya: {
      enabled: env['PEDIDOSYA_ENABLED'] === 'true',
      apiOrigin:
        env['PEDIDOSYA_API_ORIGIN'] ?? 'https://integration-middleware.stg.restaurant-partners.com',
      username: env['PEDIDOSYA_USERNAME'],
      password: env['PEDIDOSYA_PASSWORD'],
      webhookSecret: env['PEDIDOSYA_WEBHOOK_SECRET'],
      remoteId: env['PEDIDOSYA_REMOTE_ID'],
      currency: env['PEDIDOSYA_CURRENCY'] ?? 'CLP',
    },
  };
}

export function pedidosYaOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      !/^integration-middleware\.(?:stg|[a-z]{2,12})\.restaurant-partners\.com$/.test(url.hostname)
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new Error('Configura un origen HTTPS oficial de Integration Middleware.');
  }
}
