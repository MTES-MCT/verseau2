import {
  BadGatewayException,
  ConflictException,
  GatewayTimeoutException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { LoggerService } from '@shared/logger/logger.service';
import type { ExportForm, ExportStatus } from './autosurveillanceExport.gateway';
import type { VerseauExportConnection } from './verseauExport.config';
import { readVerseauExportFile } from './verseauExport.file';
import { parseVerseauExportStatus, toVerseauExportPayload } from './verseauExport.protocol';
import type { ExportFile, ExportSubmissionOutcome, VerseauExportProvider } from './verseauExport.provider';
import { discardResponse, readRejectionDetails, readResponseText } from './verseauExport.response';

const EXPORT_PATH = 'api/v1/export-xml';
const REQUEST_TIMEOUT_MS = 10_000;
const FILE_TIMEOUT_MS = 60_000;
const TIMEOUT_MESSAGE = 'Le service Verseau ne répond pas dans le délai imparti.';

type Operation = 'submit' | 'status' | 'file';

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
    const { response } = await this.request(EXPORT_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(toVerseauExportPayload(exportId, agCdn, form)),
    });

    if (response.status === 400 || response.status === 422) {
      await this.logRejection(
        'submit',
        exportId,
        response,
        'Le service Verseau a refusé la demande de génération de l’export XML',
      );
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
    const { response, timeout } = await this.request(`${EXPORT_PATH}/${exportId}/status`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    await this.checkResponse('status', exportId, response);

    let payload: unknown;
    try {
      payload = JSON.parse(await readResponseText(response));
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
      `${EXPORT_PATH}/${exportId}/file`,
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
    path: string,
    init: RequestInit,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<{ response: Response; timeout: AbortSignal }> {
    const headers = new Headers(init.headers);
    headers.set('X-Gravitee-Api-Key', this.connection.apiKey);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
    try {
      const response = await fetch(new URL(path, this.connection.baseUrl), {
        ...init,
        headers,
        signal,
        redirect: 'error',
      });
      return { response, timeout };
    } catch {
      if (timeout.aborted) {
        throw new GatewayTimeoutException(TIMEOUT_MESSAGE);
      }
      throw new BadGatewayException('Le service Verseau est inaccessible.');
    }
  }

  private async checkResponse(operation: Operation, exportId: string, response: Response): Promise<void> {
    if (response.status === 200) {
      return;
    }

    await this.logRejection(operation, exportId, response);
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

  private async logRejection(
    operation: Operation,
    exportId: string,
    response: Response,
    message = 'Le service Verseau a refusé une opération d’export',
  ): Promise<void> {
    const { reason, upstream } = await readRejectionDetails(response, this.connection.apiKey);
    this.logger.warn(message, {
      operation,
      status: response.status,
      exportId,
      reason: reason ?? (upstream ? undefined : 'Aucun motif exploitable n’a été renvoyé par Verseau.'),
      upstream,
    });
  }
}
