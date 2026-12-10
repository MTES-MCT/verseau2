import { BadGatewayException, ConflictException } from '@nestjs/common';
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

  it('logs the validation errors reported by Verseau without logging the echoed export request', async () => {
    const body = JSON.stringify({
      uuid: '6b4a964f-a741-4b44-b396-b442c34b809f',
      timestamp: '2026-12-10T16:16:57.507388533',
      errors: [
        { code: 'DATE_DEB', message: 'La date de début de période est absente ou mal formatée' },
        { code: 'AUTO', message: `Le choix Autosurveillance est absent ou mal formaté\n${apiKey}` },
      ],
      demandeExport: { exportId, libelle: form.libelle },
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, {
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
      reason:
        'DATE_DEB: La date de début de période est absente ou mal formatée; ' +
        'AUTO: Le choix Autosurveillance est absent ou mal formaté [masqué]',
    });
  });

  it('logs the upstream validation reason and export ID without exposing the API key or the raw payload', async () => {
    const body = JSON.stringify({
      title: 'Critères invalides',
      detail: `Le typeFlux est invalide.\nClé reçue : ${apiKey}`,
      errors: [null, { code: ' ', message: 422 }],
      rejectedRequest: form,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, {
        status: 422,
        headers: { 'Content-Type': 'application/problem+json' },
      }),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.submit(exportId, 42, form)).resolves.toBe('rejected');

    expect(warn).toHaveBeenCalledWith(warning, {
      operation: 'submit',
      status: 422,
      exportId,
      reason: 'Le typeFlux est invalide. Clé reçue : [masqué]',
    });
  });

  it('logs the Verseau validation error when polling an export rejected with HTTP 422', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [{ code: 'EXPORT_ID', message: `Identifiant d’export invalide.\n${apiKey}` }],
          demandeExport: form,
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.getStatus(exportId)).rejects.toBeInstanceOf(BadGatewayException);

    expect(warn).toHaveBeenCalledWith('Le service Verseau a refusé une opération d’export', {
      operation: 'status',
      status: 422,
      exportId,
      reason: 'EXPORT_ID: Identifiant d’export invalide. [masqué]',
    });
  });

  it('logs the upstream status envelope when polling returns HTTP 422 without a validation message', async () => {
    const upstream = {
      timestamp: '2026-12-10T17:32:26.238498224',
      status: 'EN_ERREUR',
      exportId: '00000000-0000-4000-8000-000000000001',
    };
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ...upstream, demandeExport: form }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.getStatus(exportId)).rejects.toBeInstanceOf(BadGatewayException);

    expect(warn).toHaveBeenCalledWith('Le service Verseau a refusé une opération d’export', {
      operation: 'status',
      status: 422,
      exportId,
      upstream,
    });
  });

  it('logs the Verseau reason when the file is unavailable and preserves the conflict', async () => {
    const reason = 'Le fichier est encore en cours de génération.';
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(reason, { status: 409, headers: { 'Content-Type': 'text/plain' } }));
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.download(exportId, new AbortController().signal)).rejects.toBeInstanceOf(ConflictException);

    expect(warn).toHaveBeenCalledWith('Le service Verseau a refusé une opération d’export', {
      operation: 'file',
      status: 409,
      exportId,
      reason,
    });
  });

  it('limits the length of a plain-text rejection reason', async () => {
    const reason = 'La période demandée est invalide. '.repeat(20);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(reason, {
        status: 400,
        headers: { 'Content-Type': 'text/plain' },
      }),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(client.submit(exportId, 42, form)).resolves.toBe('rejected');

    expect(warn).toHaveBeenCalledWith(warning, {
      operation: 'submit',
      status: 400,
      exportId,
      reason: reason.slice(0, 500),
    });
  });

  it.each([null, '<html>Erreur</html>', 'x'.repeat(16 * 1024 + 1)])(
    'keeps the validation failure when response %# has no usable reason',
    async (body) => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(body, {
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
        reason: 'Aucun motif exploitable n’a été renvoyé par Verseau.',
      });
    },
  );
});
