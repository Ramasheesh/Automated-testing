export interface TestEnvConfig {
  baseUrl: string;
  loginUrl: string;
  appBaseUrl: string;
  accountBaseUrl: string;
  email: string;
  password: string;
}

function readEnv(names: string[], fallback?: string): string {
  for (const name of names) {
    const raw = process.env[name];
    if (raw && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  if (fallback !== undefined) {
    return fallback;
  }
  throw new Error(`Missing required environment variable: ${names.join(' or ')}`);
}

export function getTestEnvConfig(): TestEnvConfig {
  const baseUrl = readEnv(['BASE_URL'], 'https://bainzo.com').replace(/\/+$/, '');
  const loginUrl = readEnv(['LOGIN_URL', 'WEBSITE_URL'], `${baseUrl}/login/`);
  const appBaseUrl = readEnv(['APP_BASE_URL'], 'https://app.bainzo.com').replace(/\/+$/, '');
  const accountBaseUrl = readEnv(['ACCOUNT_BASE_URL'], 'https://account.bainzo.com').replace(
    /\/+$/,
    ''
  );
  const email = readEnv(['TEST_USER_EMAIL', 'GMAIL_ID']);
  const password = readEnv(['TEST_USER_PASSWORD', 'PASSWORD']);

  return {
    baseUrl,
    loginUrl,
    appBaseUrl,
    accountBaseUrl,
    email,
    password,
  };
}
