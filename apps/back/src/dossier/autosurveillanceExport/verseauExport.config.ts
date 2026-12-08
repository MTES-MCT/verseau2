import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

export function isVerseauExportMock(config: ConfigService): boolean {
  return config.get<string>('VERSEAU_API_MOCK') === 'true';
}

export function getVerseauExportBaseUrl(config: ConfigService): URL {
  const url = config.get<string>('VERSEAU_EXPORT_BASE_URL')?.trim() ?? '';
  try {
    const base = new URL(url.endsWith('/') ? url : `${url}/`);
    const localHttp = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if ((base.protocol === 'https:' || localHttp) && !base.username && !base.password && !base.search && !base.hash) {
      return base;
    }
  } catch {
    // Invalid deployment settings disable this feature without preventing startup.
  }
  throw new ServiceUnavailableException('Le téléchargement des données d’autosurveillance n’est pas configuré.');
}
