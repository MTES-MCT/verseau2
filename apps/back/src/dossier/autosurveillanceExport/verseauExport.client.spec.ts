import { BadGatewayException } from '@nestjs/common';
import { LoggerService } from '@shared/logger/logger.service';
import type { ExportForm } from './autosurveillanceExport.gateway';
import { VerseauExportClient } from './verseauExport.client';

describe(VerseauExportClient.name, () => {
  const apiKey = 'test-verseau-api-key';
  const exportId = 'c3cb6ea8-fcf0-4b59-9bf7-c3042c0f968f';
  const form: ExportForm = {
    libelle: 'Export de test',
    typeFlux: 'brut',
    dateDebutPeriode: '2025-01-01',
    dateFinPeriode: '2025-12-31',
    ouvrages: [{ typeOuvrage: 'steu', codeSandre: 'STEU1' }],
    autosurveillance: true,
    rsde: false,
  };
  const logger = new LoggerService();
  const client = new VerseauExportClient({ baseUrl: new URL('https://verseau.example.test/'), apiKey }, logger);
  const warning = 'Le service Verseau a refusé la demande de génération de l’export XML';
  const rejectionWarning = 'Export XML refusé par le service Verseau';

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['brut', 13],
    ['qualifie', 14],
  ] as const)('sends the Verseau submission payload for %s data', async (typeFlux, exportFluxCode) => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 202 }));

    await expect(client.submit(exportId, 42, { ...form, typeFlux })).resolves.toBe('accepted');

    const body = fetch.mock.calls[0]?.[1]?.body;
    expect(typeof body).toBe('string');
    expect(JSON.parse(body as string)).toEqual({
      exportId,
      libelle: form.libelle,
      agCdn: 42,
      typeFlux: exportFluxCode,
      dateDebutPeriode: '2025-01-01T00:00:00Z',
      dateFinPeriode: '2025-12-31T23:59:59Z',
      listeOuvrages: [{ typeOuvrage: 'steu', codeSandre: 'STEU1' }],
      autosurveillance: true,
      RSDE: false,
    });
  });

  it.each([
    ['En cours de traitement', 'pending'],
    ['Terminé', 'ready'],
    ['Erreur', 'failed'],
  ])('maps a successful Verseau status of %s to %s', async (status, expected) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ exportId, status })));

    await expect(client.getStatus(exportId)).resolves.toBe(expected);
  });

  it('rejects a successful status response for another export', async () => {
    const body = JSON.stringify({ exportId: '00000000-0000-4000-8000-000000000001', status: 'READY' });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body));

    await expect(client.getStatus(exportId)).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('streams the export with a fallback filename when the suggested extension is invalid', async () => {
    const xml = '<Autosurveillance/>';
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(xml, {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': 'attachment; filename="command.exe"',
        },
      }),
    );

    const { filename, type, stream } = await client.download(exportId, new AbortController().signal);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }

    expect(filename).toBe(`autosurveillance-${exportId}.xml`);
    expect(type).toBe('application/xml');
    expect(Buffer.concat(chunks).toString('utf8')).toBe(xml);
  });

  it('logs the structured rejection errors reported by Verseau', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          uuid: '6b4a964f-a741-4b44-b396-b442c34b809f',
          timestamp: '2026-12-10T16:16:57.507388533',
          errors: [
            { code: 'DATE_DEB', message: 'La date de début de période est absente ou mal formatée' },
            { code: 'AUTO', message: 'Le choix Autosurveillance est absent ou mal formaté' },
          ],
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.submit(exportId, 42, form)).resolves.toBe('rejected');

    expect(warn).toHaveBeenCalledWith(warning, {
      operation: 'submit',
      status: 422,
      exportId,
      errors: [
        { code: 'DATE_DEB', message: 'La date de début de période est absente ou mal formatée' },
        { code: 'AUTO', message: 'Le choix Autosurveillance est absent ou mal formaté' },
      ],
    });
  });

  it('logs rejection errors without a UUID or timestamp', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [{ code: 'USER_INCONNU', message: 'Utilisateur inconnu' }],
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.submit(exportId, 42, form)).resolves.toBe('rejected');

    expect(warn).toHaveBeenCalledWith(warning, {
      operation: 'submit',
      status: 422,
      exportId,
      errors: [{ code: 'USER_INCONNU', message: 'Utilisateur inconnu' }],
    });
  });

  it('rejects a status poll with HTTP 422 using the structured errors as JSON details', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          uuid: 'c3634ea9-88a2-4fdc-9cfd-e15155a6161d',
          timestamp: '2026-12-10T18:51:10.560346234',
          errors: [{ code: 'EXPORT_ID', message: 'Identifiant d’export invalide.' }],
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const error: unknown = await client.getStatus(exportId).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect(JSON.parse((error as BadGatewayException).message)).toEqual({
      operation: 'status',
      status: 422,
      exportId,
      errors: [{ code: 'EXPORT_ID', message: 'Identifiant d’export invalide.' }],
    });

    expect(warn).toHaveBeenCalledWith(rejectionWarning, {
      operation: 'status',
      status: 422,
      exportId,
      errors: [{ code: 'EXPORT_ID', message: 'Identifiant d’export invalide.' }],
    });
  });

  it('keeps the failure when a 422 status response does not match the rejection format', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          timestamp: '2026-12-10T17:32:26.238498224',
          status: 'EN_ERREUR',
          exportId: '00000000-0000-4000-8000-000000000001',
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.getStatus(exportId)).rejects.toBeInstanceOf(BadGatewayException);

    expect(warn).toHaveBeenCalledWith(rejectionWarning, {
      operation: 'status',
      status: 422,
      exportId,
      errors: [],
    });
  });

  it('keeps the failure when the file is unavailable without structured errors', async () => {
    const reason = 'Le fichier est encore en cours de génération.';
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(reason, { status: 409, headers: { 'Content-Type': 'text/plain' } }));
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const error: unknown = await client
      .download(exportId, new AbortController().signal)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect(JSON.parse((error as BadGatewayException).message)).toEqual({
      operation: 'file',
      status: 409,
      exportId,
      errors: [],
    });

    expect(warn).toHaveBeenCalledWith(rejectionWarning, {
      operation: 'file',
      status: 409,
      exportId,
      errors: [],
      remoteError: reason,
    });
  });

  it('logs the gateway message without unrelated response fields', async () => {
    const body = { error: 'Bad Gateway', message: 'Accès refusé', trace: 'internal details' };
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status: 502 }));
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.download(exportId, new AbortController().signal)).rejects.toBeInstanceOf(BadGatewayException);

    expect(warn).toHaveBeenCalledWith(rejectionWarning, {
      operation: 'file',
      status: 502,
      exportId,
      errors: [],
      remoteError: 'Accès refusé',
    });
  });

  it.each([null, '<html>Erreur</html>', 'x'.repeat(16 * 1024 + 1)])(
    'keeps the validation failure when the rejection body cannot be parsed (%#)',
    async (rawBody) => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(rawBody, {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

      await expect(client.submit(exportId, 42, form)).resolves.toBe('rejected');

      expect(warn).toHaveBeenCalledWith(warning, {
        operation: 'submit',
        status: 422,
        exportId,
        errors: [],
      });
    },
  );
});
