import { ConfigService } from '@nestjs/config';
import { LoggerServiceMock } from '@shared/logger/logger.mock';
import { verseauExportFactory } from './verseauExport.factory';
import { VerseauExportMock } from './verseauExport.mock';

describe('verseauExportFactory', () => {
  const logger = new LoggerServiceMock();

  it.each([undefined, '', '  '])('throws during setup when the real API key is %j', (apiKey) => {
    const values: Record<string, string | undefined> = {
      VERSEAU_API_MOCK: 'false',
      VERSEAU_EXPORT_BASE_URL: 'https://verseau.example.test/',
      X_GRAVITEE_API_KEY: apiKey,
    };
    const config = new ConfigService();
    jest.spyOn(config, 'get').mockImplementation((key) => values[key]);

    expect(() => verseauExportFactory.useFactory(config, logger)).toThrow('X_GRAVITEE_API_KEY');
  });

  it('requires HTTPS even for a loopback URL', () => {
    const config = new ConfigService({
      VERSEAU_API_MOCK: 'false',
      VERSEAU_EXPORT_BASE_URL: 'http://127.0.0.1/',
      X_GRAVITEE_API_KEY: 'test-key',
    });

    expect(() => verseauExportFactory.useFactory(config, logger)).toThrow(
      'Le téléchargement des données d’autosurveillance n’est pas configuré.',
    );
  });

  it('selects the mock without requiring real credentials', async () => {
    const config = new ConfigService({ VERSEAU_API_MOCK: 'true', VERSEAU_EXPORT_BASE_URL: '', X_GRAVITEE_API_KEY: '' });
    const provider = verseauExportFactory.useFactory(config, logger);

    expect(provider).toBeInstanceOf(VerseauExportMock);
    await expect(provider.getStatus('c3cb6ea8-fcf0-4b59-9bf7-c3042c0f968f')).resolves.toBe('ready');
  });
});
