import {
  BadGatewayException,
  ConflictException,
  GatewayTimeoutException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { LoggerService } from '@shared/logger/logger.service';
import { sanitizeFilename } from '@shared/schema/filename.service';
import type { ExportForm } from './autosurveillanceExport.gateway';
import type { ExportFile, ExportStatus, VerseauExportProvider } from './verseauExport.provider';

const EXPORT_PATH = 'api/v1/export-xml';
const REQUEST_TIMEOUT_MS = 10_000;
const FILE_TIMEOUT_MS = 60_000;
const MAX_STATUS_BYTES = 16 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

const statusResponse = z.object({ exportId: z.uuid(), status: z.string() });
type Operation = 'submit' | 'status' | 'file';

const upstreamStatuses = new Map<string, ExportStatus>([
  ['ACCEPTED', 'pending'],
  ['QUEUED', 'pending'],
  ['PENDING', 'pending'],
  ['PROCESSING', 'pending'],
  ['EN_ATTENTE', 'pending'],
  ['EN_COURS', 'pending'],
  ['EN_COURS_DE_TRAITEMENT', 'pending'],
  ['READY', 'ready'],
  ['COMPLETED', 'ready'],
  ['TERMINE', 'ready'],
  ['DISPONIBLE', 'ready'],
  ['FAILED', 'failed'],
  ['ERROR', 'failed'],
  ['ECHEC', 'failed'],
  ['ERREUR', 'failed'],
]);

const fileTypes = new Map([
  ['application/xml', '.xml'],
  ['text/xml', '.xml'],
  ['application/zip', '.zip'],
  ['application/x-zip-compressed', '.zip'],
  ['application/gzip', '.gz'],
  ['application/x-gzip', '.gz'],
]);

export class VerseauExportClient implements VerseauExportProvider {
  constructor(
    private readonly config: ConfigService,
    private readonly logger: LoggerService,
  ) {
    this.logger.setContext(VerseauExportClient.name);
  }

  requireConfiguration(): void {
    this.getSettings();
  }

  async submit(exportId: string, agCdn: number, form: ExportForm): Promise<void> {
    // Provisional wire values: OpenAPI gives the field names and string types, but no examples or enums.
    const { response } = await this.request('submit', exportId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exportId,
        libelle: form.libelle,
        agCdn: String(agCdn),
        typeFlux: form.typeFlux === 'brut' ? 'BRUT' : 'QUALIFIE',
        dateDebutPeriode: form.dateDebutPeriode,
        dateFinPeriode: form.dateFinPeriode,
        listeOuvrages: form.ouvrages.map(({ typeOuvrage, codeSandre }) => ({
          typeOuvrage: typeOuvrage.toUpperCase(),
          codeSandre,
        })),
        autosurveillance: String(form.autosurveillance),
        RSDE: String(form.rsde),
      }),
    });
    await this.discard(response);
  }

  async getStatus(exportId: string, signal?: AbortSignal): Promise<ExportStatus> {
    const { response, timeout } = await this.request('status', exportId, {
      headers: { Accept: 'application/json' },
      signal,
    });
    let payload: unknown;
    try {
      const chunks: Uint8Array[] = [];
      for await (const chunk of this.readBody(response, MAX_STATUS_BYTES)) {
        chunks.push(chunk);
      }
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      if (timeout.aborted) {
        throw new GatewayTimeoutException('Le service Verseau ne répond pas dans le délai imparti.');
      }
      throw new BadGatewayException('Réponse de suivi invalide du service Verseau.');
    }

    const result = statusResponse.safeParse(payload);
    if (!result.success || result.data.exportId.toLowerCase() !== exportId) {
      throw new BadGatewayException('Réponse de suivi invalide du service Verseau.');
    }
    const normalized = result.data.status
      .trim()
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/[\s-]+/g, '_')
      .toUpperCase();
    const status = upstreamStatuses.get(normalized);
    if (!status) {
      throw new BadGatewayException('État d’export non reconnu par Verseau2.');
    }
    return status;
  }

  async download(exportId: string, signal: AbortSignal): Promise<ExportFile> {
    const { response } = await this.request('file', exportId, {
      headers: {
        Accept: 'application/xml, text/xml, application/zip, application/gzip, application/octet-stream',
        'Accept-Encoding': 'identity',
      },
      signal,
    });
    const type =
      response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream';
    const size = Number(response.headers.get('content-length'));
    if (
      (!fileTypes.has(type) && type !== 'application/octet-stream') ||
      !response.body ||
      size > MAX_FILE_BYTES ||
      response.headers.get('content-length') === '0'
    ) {
      await this.discard(response);
      throw new BadGatewayException('Fichier invalide ou trop volumineux renvoyé par le service Verseau.');
    }

    const filename = this.fileName(response.headers.get('content-disposition'), type, exportId);
    return { stream: Readable.from(this.readBody(response, MAX_FILE_BYTES), { objectMode: false }), filename, type };
  }

  private getSettings() {
    const token = this.config.get<string>('VERSEAU_EXPORT_TOKEN')?.trim() ?? '';
    const url = this.config.get<string>('VERSEAU_EXPORT_BASE_URL')?.trim() ?? '';
    try {
      const base = new URL(url.endsWith('/') ? url : `${url}/`);
      const localHttp = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
      if (
        (base.protocol === 'https:' || localHttp) &&
        !base.username &&
        !base.password &&
        !base.search &&
        !base.hash
        // /^[A-Za-z0-9._~+/-]+=*$/.test(token)
      ) {
        return { base, token };
      }
    } catch {
      // Invalid deployment settings disable this feature without preventing API startup.
    }
    throw new ServiceUnavailableException('Le téléchargement des données d’autosurveillance n’est pas configuré.');
  }

  private async request(
    operation: Operation,
    exportId: string,
    init: RequestInit,
  ): Promise<{ response: Response; timeout: AbortSignal }> {
    const { base, token } = this.getSettings();
    const path = operation === 'submit' ? EXPORT_PATH : `${EXPORT_PATH}/${exportId}/${operation}`;
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const timeout = AbortSignal.timeout(operation === 'file' ? FILE_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
    let response: Response;
    try {
      response = await fetch(new URL(path, base), { ...init, headers, signal, redirect: 'error' });
    } catch {
      if (timeout.aborted) {
        throw new GatewayTimeoutException('Le service Verseau ne répond pas dans le délai imparti.');
      }
      throw new BadGatewayException('Le service Verseau est inaccessible.');
    }

    // The local server reserves the UUID before sending it. A retry of that UUID may return 202 upstream.
    if (response.status === 200 || (operation === 'submit' && response.status === 202)) {
      return { response, timeout };
    }
    await this.discard(response);
    this.logger.warn('Le service Verseau a refusé une opération d’export', { operation, status: response.status });
    if ([401, 403, 429, 503].includes(response.status)) {
      throw new ServiceUnavailableException('Le service Verseau est temporairement indisponible.');
    }
    if (operation === 'submit' && [400, 422].includes(response.status)) {
      throw new UnprocessableEntityException('Le service Verseau a refusé les critères de la demande d’export.');
    }
    if (operation === 'file' && [404, 409].includes(response.status)) {
      throw new ConflictException('Le fichier d’export n’est pas disponible.');
    }
    if (response.status === 404) {
      throw new NotFoundException('Export introuvable dans le service Verseau.');
    }
    throw new BadGatewayException('Réponse inattendue du service Verseau.');
  }

  private async discard(response: Response): Promise<void> {
    await response.body?.cancel().catch(() => undefined);
  }

  private async *readBody(response: Response, maxBytes: number): AsyncGenerator<Uint8Array> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Empty export response');
    }
    let bytes = 0;
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) {
          throw new Error('Export response too large');
        }
        yield chunk.value;
      }
      if (bytes === 0) {
        throw new Error('Empty export response');
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private fileName(disposition: string | null, type: string, exportId: string): string {
    const extended = /(?:^|;)\s*filename\*=UTF-8'[^']*'([^;]+)/i.exec(disposition ?? '')?.[1];
    const plain = /(?:^|;)\s*filename=(?:"([^"]*)"|([^;]*))/i.exec(disposition ?? '');
    let suggested = plain?.[1] ?? plain?.[2] ?? '';
    if (extended) {
      try {
        suggested = decodeURIComponent(extended.trim());
      } catch {
        // Fall back to the plain filename.
      }
    }
    const filename = sanitizeFilename(suggested).replace(/[\u202A-\u202E\u2066-\u2069]/g, '');
    const extension = fileTypes.get(type);
    const suggestedExtension = /\.(xml|zip|gz)$/i.exec(filename)?.[0].toLowerCase();
    if (filename.length <= 160 && suggestedExtension && (!extension || extension === suggestedExtension)) {
      return filename;
    }
    return `autosurveillance-${exportId}${extension ?? '.xml'}`;
  }
}
