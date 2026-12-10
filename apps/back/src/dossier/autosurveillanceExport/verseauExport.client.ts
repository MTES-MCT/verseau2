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
import type { ExportForm, ExportStatus } from './autosurveillanceExport.gateway';
import { getVerseauExportBaseUrl } from './verseauExport.config';
import type { ExportFile, VerseauExportProvider } from './verseauExport.provider';

const EXPORT_PATH = 'api/v1/export-xml';
const REQUEST_TIMEOUT_MS = 10_000;
const FILE_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_TEXT_BYTES = 16 * 1024;
const MAX_REJECTION_REASON_LENGTH = 500;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

const statusResponse = z.object({ exportId: z.uuid(), status: z.string() });
const rejectionStatusResponse = z.object({
  exportId: z.uuid(),
  status: z.string().regex(/^[A-Z][A-Z0-9_]{0,49}$/),
  timestamp: z.iso.datetime({ local: true, offset: true }).max(40),
});
type Operation = 'submit' | 'status' | 'file';
type RejectionDetails = { reason?: string; upstream?: z.infer<typeof rejectionStatusResponse> };

// Codes v_flu_cod pour les flux d'export (type E).
const exportFluxCodes: Record<ExportForm['typeFlux'], number> = {
  brut: 13,
  qualifie: 14,
};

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

  async submit(exportId: string, agCdn: number, form: ExportForm, signal?: AbortSignal): Promise<void> {
    const { response } = await this.request('submit', exportId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        exportId,
        libelle: form.libelle,
        agCdn,
        typeFlux: exportFluxCodes[form.typeFlux],
        dateDebutPeriode: `${form.dateDebutPeriode}T00:00:00Z`,
        dateFinPeriode: `${form.dateFinPeriode}T23:59:59Z`,
        listeOuvrages: form.ouvrages.map(({ typeOuvrage, codeSandre }) => ({
          typeOuvrage,
          codeSandre,
        })),
        autosurveillance: form.autosurveillance,
        RSDE: form.rsde,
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
      payload = JSON.parse(await this.readResponseText(response));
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

  private async request(
    operation: Operation,
    exportId: string,
    init: RequestInit,
  ): Promise<{ response: Response; timeout: AbortSignal }> {
    const base = getVerseauExportBaseUrl(this.config);
    const apiKey = this.config.get<string>('X_GRAVITEE_API_KEY')?.trim() ?? '';
    const path = operation === 'submit' ? EXPORT_PATH : `${EXPORT_PATH}/${exportId}/${operation}`;
    const headers = new Headers(init.headers);
    headers.set('X-Gravitee-Api-Key', apiKey);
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
    const submissionRejected = operation === 'submit' && [400, 422].includes(response.status);
    const { reason, upstream } = await this.readRejectionDetails(response, apiKey);
    this.logger.warn(
      submissionRejected
        ? 'Le service Verseau a refusé la demande de génération de l’export XML'
        : 'Le service Verseau a refusé une opération d’export',
      {
        operation,
        status: response.status,
        exportId,
        reason: reason ?? (upstream ? undefined : 'Aucun motif exploitable n’a été renvoyé par Verseau.'),
        upstream,
      },
    );
    if (submissionRejected) {
      throw new UnprocessableEntityException('Le service Verseau a refusé les critères de la demande d’export.');
    }
    if ([401, 403, 429, 503].includes(response.status)) {
      throw new ServiceUnavailableException('Le service Verseau est temporairement indisponible.');
    }
    if (operation === 'file' && [404, 409].includes(response.status)) {
      throw new ConflictException('Le fichier d’export n’est pas disponible.');
    }
    if (response.status === 404) {
      throw new NotFoundException('Export introuvable dans le service Verseau.');
    }
    throw new BadGatewayException('Réponse inattendue du service Verseau.');
  }

  private async readRejectionDetails(response: Response, apiKey: string): Promise<RejectionDetails> {
    const redactApiKey = (value: string) => (apiKey ? value.replaceAll(apiKey, '[masqué]') : value);
    try {
      const body = await this.readResponseText(response);
      const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      let reason: string | undefined;
      let upstream: RejectionDetails['upstream'];
      if (contentType === 'text/plain') {
        reason = body;
      } else {
        const payload: unknown = JSON.parse(body);
        const status = rejectionStatusResponse.safeParse(payload);
        if (status.success) {
          upstream = {
            exportId: redactApiKey(status.data.exportId),
            status: redactApiKey(status.data.status),
            timestamp: redactApiKey(status.data.timestamp),
          };
        }
        if (typeof payload === 'object' && payload !== null) {
          const { errors, detail, message, title, error } = payload as Record<string, unknown>;
          if (Array.isArray(errors)) {
            reason = errors
              .map((entry: unknown) => {
                if (typeof entry !== 'object' || entry === null) {
                  return '';
                }
                const { code, message } = entry as Record<string, unknown>;
                return [code, message]
                  .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
                  .map((value) => value.trim())
                  .join(': ');
              })
              .filter(Boolean)
              .join('; ');
          }
          reason ||= [detail, message, title, error].find(
            (value): value is string => typeof value === 'string' && value.trim().length > 0,
          );
        }
      }
      const sanitizedReason = redactApiKey(reason ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_REJECTION_REASON_LENGTH);
      return { reason: sanitizedReason || undefined, upstream };
    } catch {
      // An unreadable error body must not change how a rejected export is handled.
      return {};
    }
  }

  private async readResponseText(response: Response): Promise<string> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of this.readBody(response, MAX_RESPONSE_TEXT_BYTES)) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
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
