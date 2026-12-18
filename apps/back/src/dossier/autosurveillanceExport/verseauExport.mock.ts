import { Readable } from 'node:stream';
import type { ExportStatus } from './autosurveillanceExport.gateway';
import type { ExportFile, ExportSubmissionOutcome, VerseauExportProvider } from './verseauExport.provider';

const XML_FIXTURE = '<?xml version="1.0" encoding="UTF-8"?>\n<Autosurveillance mock="true"/>\n';

export class VerseauExportMock implements VerseauExportProvider {
  submit(): Promise<ExportSubmissionOutcome> {
    return Promise.resolve('accepted');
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
