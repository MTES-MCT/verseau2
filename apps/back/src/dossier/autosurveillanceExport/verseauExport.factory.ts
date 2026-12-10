import { ConfigService } from '@nestjs/config';
import { LoggerService } from '@shared/logger/logger.service';
import { VerseauExportClient } from './verseauExport.client';
import { resolveVerseauExportConfig } from './verseauExport.config';
import { VerseauExportMock } from './verseauExport.mock';
import { VerseauExportProvider } from './verseauExport.provider';

export const verseauExportFactory = {
  provide: VerseauExportProvider,
  inject: [ConfigService, LoggerService],
  useFactory: (config: ConfigService, logger: LoggerService): VerseauExportProvider => {
    if (config.get<string>('VERSEAU_API_MOCK') === 'true') {
      logger.setContext('VerseauExportFactory');
      logger.warn('Le mode simulé est actif pour l’export Verseau.');
      return new VerseauExportMock();
    }

    const connection = resolveVerseauExportConfig(config);
    return new VerseauExportClient(connection, logger);
  },
};
