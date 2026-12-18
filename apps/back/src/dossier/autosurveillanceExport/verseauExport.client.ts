import { BadGatewayException, GatewayTimeoutException } from '@nestjs/common';
import { LoggerService } from '@shared/logger/logger.service';
import type { ExportForm, ExportStatus } from './autosurveillanceExport.gateway';
import type { VerseauExportConnection } from './verseauExport.config';
import { readVerseauExportFile } from './verseauExport.file';
import { parseVerseauExportStatus, toVerseauExportPayload } from './verseauExport.protocol';
import type { ExportFile, ExportSubmissionOutcome, VerseauExportProvider } from './verseauExport.provider';
import { discardResponse, readRejectionDetails, type RejectionError } from './verseauExport.response';

const EXPORT_PATH = 'api/v1/export-xml';
const REQUEST_TIMEOUT_MS = 10_000;
const FILE_TIMEOUT_MS = 60_000;
const TIMEOUT_MESSAGE = 'Le service Verseau ne répond pas dans le délai imparti.';
const SUBMIT_REJECTED_MESSAGE = 'Le service Verseau a refusé la demande de génération de l’export XML';
const REJECTED_MESSAGE = 'Export XML refusé par le service Verseau';

type Operation = 'submit' | 'status' | 'file';
type RejectionContext = { operation: Operation; status: number; exportId: string; errors: RejectionError[] };

export class VerseauExportClient implements VerseauExportProvider {
  constructor(
    private readonly connection: VerseauExportConnection,
    private readonly logger: LoggerService,
  ) {
    this.logger.setContext(VerseauExportClient.name);
  }

  async submit(
    exportId: string,
    agCdn: number,
    form: ExportForm,
    signal?: AbortSignal,
  ): Promise<ExportSubmissionOutcome> {
    const { response } = await this.request('submit', exportId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(toVerseauExportPayload(exportId, agCdn, form)),
    });

    if (response.status === 400 || response.status === 422) {
      await this.logRejection('submit', exportId, response, SUBMIT_REJECTED_MESSAGE);
      return 'rejected';
    }

    // A retry with the UUID reserved locally may return 202 upstream.
    if (response.status !== 202) {
      await this.checkResponse('submit', exportId, response);
    }
    await discardResponse(response);
    return 'accepted';
  }

  async getStatus(exportId: string, signal?: AbortSignal): Promise<ExportStatus> {
    const { response, timeout } = await this.request('status', exportId, {
      headers: { Accept: 'application/json' },
      signal,
    });
    await this.checkResponse('status', exportId, response);

    let payload: unknown;
    try {
      payload = JSON.parse(await response.text());
    } catch {
      if (timeout.aborted) {
        throw new GatewayTimeoutException(TIMEOUT_MESSAGE);
      }
      throw new BadGatewayException('Réponse de suivi invalide du service Verseau.');
    }
    return parseVerseauExportStatus(payload, exportId);
  }

  async download(exportId: string, signal: AbortSignal): Promise<ExportFile> {
    const { response } = await this.request(
      'file',
      exportId,
      {
        headers: {
          Accept: 'application/xml, text/xml, application/zip, application/gzip, application/octet-stream',
          'Accept-Encoding': 'identity',
        },
        signal,
      },
      FILE_TIMEOUT_MS,
    );
    await this.checkResponse('file', exportId, response);
    return readVerseauExportFile(response, exportId);
  }

  private async request(
    operation: Operation,
    exportId: string,
    init: RequestInit,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<{ response: Response; timeout: AbortSignal }> {
    const path = operation === 'submit' ? EXPORT_PATH : `${EXPORT_PATH}/${exportId}/${operation}`;
    const context = { operation, verseauExportId: exportId, method: init.method ?? 'GET', timeoutMs };
    const level = operation === 'status' ? 'debug' : 'log';
    const headers = new Headers(init.headers);
    headers.set('X-Gravitee-Api-Key', this.connection.apiKey);
    this.logger[level]('Début de la requête d’export XML vers Verseau', context);
    const startedAt = performance.now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
    let response: Response;
    try {
      response = await fetch(new URL(path, this.connection.baseUrl), {
        ...init,
        headers,
        signal,
        redirect: 'error',
      });
    } catch {
      this.logger.warn('Échec de la requête d’export XML avant réception des en-têtes de Verseau', {
        ...context,
        durationMs: Math.round(performance.now() - startedAt),
        reason: timeout.aborted ? 'timeout' : signal.aborted ? 'aborted' : 'network',
      });
      if (timeout.aborted) {
        throw new GatewayTimeoutException(TIMEOUT_MESSAGE);
      }
      throw new BadGatewayException('Le service Verseau est inaccessible.');
    }
    this.logger[level]('En-têtes de la réponse d’export XML reçus de Verseau', {
      ...context,
      status: response.status,
      durationMs: Math.round(performance.now() - startedAt),
    });
    return { response, timeout };
  }

  private async checkResponse(operation: Operation, exportId: string, response: Response): Promise<void> {
    if (response.status === 200) {
      return;
    }

    const details = await this.logRejection(operation, exportId, response, REJECTED_MESSAGE);
    throw new BadGatewayException(JSON.stringify(details));
  }

  private async logRejection(
    operation: Operation,
    exportId: string,
    response: Response,
    message: string,
  ): Promise<RejectionContext> {
    const { errors, remoteError } = await readRejectionDetails(response);
    const details = { operation, status: response.status, exportId, errors };
    this.logger.warn(message, remoteError ? { ...details, remoteError } : details);
    return details;
  }
}
