import { resolveAntivirusTimeoutMs } from '../antivirus/antivirus.config';

/** Leave time for persistence after the S3 and scanner deadline. */
export function antivirusScanOptions() {
  const scanTimeoutMs = resolveAntivirusTimeoutMs(process.env.ANTIVIRUS_TIMEOUT_MS);
  return {
    expireInSeconds: Math.ceil(scanTimeoutMs / 1000) + 150,
    retryLimit: 3,
    retryDelay: 30,
    retryBackoff: true,
    retryDelayMax: 120,
  };
}
