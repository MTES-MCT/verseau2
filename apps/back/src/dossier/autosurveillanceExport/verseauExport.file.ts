import { BadGatewayException } from '@nestjs/common';
import { Readable } from 'node:stream';
import { sanitizeFilename } from '@shared/schema/filename.service';
import type { ExportFile } from './verseauExport.provider';
import { discardResponse, getResponseMediaType } from './verseauExport.response';

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const fileTypes = new Map([
  ['application/xml', '.xml'],
  ['text/xml', '.xml'],
  ['application/zip', '.zip'],
  ['application/x-zip-compressed', '.zip'],
  ['application/gzip', '.gz'],
  ['application/x-gzip', '.gz'],
]);

export async function readVerseauExportFile(response: Response, exportId: string): Promise<ExportFile> {
  const type = getResponseMediaType(response) || 'application/octet-stream';
  const contentLength = response.headers.get('content-length');
  if (
    (!fileTypes.has(type) && type !== 'application/octet-stream') ||
    !response.body ||
    Number(contentLength) > MAX_FILE_BYTES ||
    contentLength === '0'
  ) {
    await discardResponse(response);
    throw new BadGatewayException('Fichier invalide ou trop volumineux renvoyé par le service Verseau.');
  }

  const filename = getExportFilename(response.headers.get('content-disposition'), type, exportId);
  return { stream: Readable.from(readFileBody(response, MAX_FILE_BYTES), { objectMode: false }), filename, type };
}

async function* readFileBody(response: Response, maxBytes: number): AsyncGenerator<Uint8Array> {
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

function getExportFilename(disposition: string | null, type: string, exportId: string): string {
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
