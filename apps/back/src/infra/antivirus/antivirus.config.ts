import { ConfigService } from '@nestjs/config';

// The scanner's 120s default leaves 30s for the initial S3 request and transport overhead.
export const ANTIVIRUS_DEFAULT_TIMEOUT_MS = 150_000;

export interface AntivirusHttpConfig {
  url: string;
  token: string;
  timeoutMs: number;
}

export function isAntivirusBypassed(config: ConfigService): boolean {
  const bypass = config.get<unknown>('ANTIVIRUS_BYPASS');
  if (bypass !== undefined && bypass !== 'true' && bypass !== 'false') {
    throw new Error('ANTIVIRUS_BYPASS must be true or false');
  }
  return bypass === 'true';
}

export function resolveAntivirusTimeoutMs(rawTimeout?: string | number | null): number {
  const value = rawTimeout ?? ANTIVIRUS_DEFAULT_TIMEOUT_MS;
  const timeoutMs = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new Error('ANTIVIRUS_TIMEOUT_MS must be an integer between 1 and 600000');
  }
  return timeoutMs;
}

export function resolveAntivirusConfig(config: ConfigService): AntivirusHttpConfig {
  const endpoint = config.get<string>('ANTIVIRUS_URL');
  const token = config.get<string>('ANTIVIRUS_TOKEN');
  if (!endpoint || !token || !/^[\x21-\x7e]{32,}$/.test(token)) {
    throw new Error('ANTIVIRUS_URL and ANTIVIRUS_TOKEN are required for the private antivirus gateway');
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('ANTIVIRUS_URL must be a private HTTP endpoint on port 3011');
  }
  if (
    url.protocol !== 'http:' ||
    (url.port !== '3011' && url.port !== '3031') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('ANTIVIRUS_URL must be a private HTTP origin on port 3011 without credentials, path or query');
  }
  if (config.get<string>('NODE_ENV') === 'production') {
    // Scalingo process-type DNS, not a public app URL, container IP, or numbered container.
    // https://doc.scalingo.com/platform/networking/private/concepts
    const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
    const privateProcessHost = new RegExp(
      `^[a-z][a-z0-9-]*\\.ap-${uuid}\\.pn-${uuid}\\.private-network\\.internal\\.?$`,
    );
    const processType = url.hostname.split('.')[0];
    if (!privateProcessHost.test(url.hostname) || ['web', 'tcp', 'postdeploy'].includes(processType)) {
      throw new Error('Production ANTIVIRUS_URL requires a non-public Scalingo process-type private DNS hostname');
    }
  }
  const timeoutMs = resolveAntivirusTimeoutMs(config.get<string | number>('ANTIVIRUS_TIMEOUT_MS'));
  return { url: new URL('/scan', url).href, token, timeoutMs };
}

export function resolveAntivirusMode(config: ConfigService): 'http' | 'mock' | 'bypass' | 'unconfigured' {
  const provider = config.get<unknown>('ANTIVIRUS_PROVIDER');
  const production = config.get<string>('NODE_ENV') === 'production';
  if (provider !== undefined && provider !== 'http' && provider !== 'mock') {
    throw new Error('ANTIVIRUS_PROVIDER must be http or mock');
  }
  if (production && provider === 'mock') {
    throw new Error('ANTIVIRUS_PROVIDER=mock is forbidden in production');
  }
  if (isAntivirusBypassed(config)) {
    return 'bypass';
  }
  if (provider) {
    return provider;
  }
  return production || config.get('ANTIVIRUS_URL') || config.get('ANTIVIRUS_TOKEN') ? 'http' : 'unconfigured';
}

export function validateAntivirusEnv(env: Record<string, unknown>): void {
  const config = new ConfigService(env);
  if (resolveAntivirusMode(config) === 'http') {
    resolveAntivirusConfig(config);
  }
}
