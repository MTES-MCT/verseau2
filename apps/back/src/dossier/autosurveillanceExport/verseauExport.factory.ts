import { ConfigService } from '@nestjs/config';
import { LoggerService } from '@shared/logger/logger.service';
import { VerseauExportClient } from './verseauExport.client';
import { isVerseauExportMock } from './verseauExport.config';
import { VerseauExportMock } from './verseauExport.mock';
import { VerseauExportProvider } from './verseauExport.provider';

export const verseauExportFactory = {
  provide: VerseauExportProvider,
  inject: [ConfigService, LoggerService],
  useFactory: (config: ConfigService, logger: LoggerService): VerseauExportProvider => {
    if (isVerseauExportMock(config)) {
      logger.setContext('VerseauExportFactory');
      logger.warn('Le mode simulé est actif pour l’export Verseau.');
      return new VerseauExportMock();
    }

    return new VerseauExportClient(config, logger);
  },
};
