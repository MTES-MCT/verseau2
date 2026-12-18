import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

export type VerseauExportConnection = { baseUrl: URL; apiKey: string };

export function resolveVerseauExportConfig(config: ConfigService): VerseauExportConnection {
  const apiKey = config.getOrThrow<string>('X_GRAVITEE_API_KEY')?.trim();
  if (!apiKey) {
    throw new ServiceUnavailableException('X_GRAVITEE_API_KEY doit être renseignée lorsque VERSEAU_API_MOCK=false.');
  }
  const url = config.get<string>('VERSEAU_EXPORT_BASE_URL')?.trim() ?? '';
  try {
    const base = new URL(url.endsWith('/') ? url : `${url}/`);
    if (base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash) {
      return { baseUrl: base, apiKey };
    }
  } catch {
    // Malformed URLs are reported as configuration errors below.
  }
  throw new ServiceUnavailableException('Le téléchargement des données d’autosurveillance n’est pas configuré.');
}
