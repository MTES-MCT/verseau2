import { Readable } from 'node:stream';
import type { ExportFile, ExportStatus, VerseauExportProvider } from './verseauExport.provider';

const XML_FIXTURE = '<?xml version="1.0" encoding="UTF-8"?>\n<Autosurveillance mock="true"/>\n';

export class VerseauExportMock implements VerseauExportProvider {
  requireConfiguration(): void {}

  submit(): Promise<void> {
    return Promise.resolve();
  }

  getStatus(): Promise<ExportStatus> {
    return Promise.resolve('ready');
  }

  download(exportId: string): Promise<ExportFile> {
    return Promise.resolve({
      stream: Readable.from([Buffer.from(XML_FIXTURE)], { objectMode: false }),
      filename: `autosurveillance-mock-${exportId}.xml`,
      type: 'application/xml',
    });
  }
}
