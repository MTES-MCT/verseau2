import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { HasUserAccessToOuvragesGuard } from './hasUserAccessToOuvrages.guard';
import type { DroitsOuvragesParIntervenant, IntervenantAuth } from '@masa/masa.dto';

const makeIntervenant = (itvCdn: number, itvRfa: string): IntervenantAuth => ({
  intervenantId: itvCdn,
  intervenantSiret: itvRfa,
});

describe('HasUserAccessToOuvragesGuard', () => {
  let guard: HasUserAccessToOuvragesGuard;

  const mockLogger = {
    warn: jest.fn(),
    setContext: jest.fn(),
  };

  const mockMasaProvider = {
    findIntervenantById: jest.fn(),
    findVSteuSclItvByItvRfa: jest.fn<Promise<DroitsOuvragesParIntervenant>, [string]>(),
  };

  function buildContext(user: unknown, request: Record<string, unknown> = {}): ExecutionContext {
    request.user = user;
    return {
      switchToHttp: jest.fn().mockReturnValue({
        getRequest: jest.fn().mockReturnValue(request),
      }),
    } as unknown as ExecutionContext;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    guard = new HasUserAccessToOuvragesGuard(mockLogger as never, mockMasaProvider as never);
  });

  it('lève ForbiddenException si itvCdn est null', async () => {
    const context = buildContext({ itvCdn: null });

    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
    expect(mockMasaProvider.findIntervenantById).not.toHaveBeenCalled();
  });

  it("lève ForbiddenException si l'intervenant n'est pas trouvé", async () => {
    mockMasaProvider.findIntervenantById.mockResolvedValue(null);
    const context = buildContext({ itvCdn: 42 });

    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
    expect(mockMasaProvider.findVSteuSclItvByItvRfa).not.toHaveBeenCalled();
  });

  it("lève ForbiddenException si l'intervenant n'a pas d'itvRfa", async () => {
    mockMasaProvider.findIntervenantById.mockResolvedValue(makeIntervenant(42, ''));
    const context = buildContext({ itvCdn: 42 });

    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
    expect(mockMasaProvider.findVSteuSclItvByItvRfa).not.toHaveBeenCalled();
  });

  it("lève ForbiddenException si aucun ouvrage autorisé n'est trouvé", async () => {
    mockMasaProvider.findIntervenantById.mockResolvedValue(makeIntervenant(42, 'SIRET001'));
    mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
      ouvrageDepollutionCodes: [],
      systemeCollecteCodes: [],
    });
    const context = buildContext({ itvCdn: 42 });

    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
  });

  it('attache les codes STEU et SCL autorisés à la requête et retourne true', async () => {
    mockMasaProvider.findIntervenantById.mockResolvedValue(makeIntervenant(42, 'SIRET001'));
    mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
      ouvrageDepollutionCodes: ['STEU001', 'STEU002'],
      systemeCollecteCodes: ['SCL001', 'SCL002'],
    });

    const req: Record<string, unknown> = {};
    const context = buildContext({ itvCdn: 42 }, req);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(req.authorizedSteuCdas).toEqual(['STEU001', 'STEU002']);
    expect(req.authorizedSclCdas).toEqual(['SCL001', 'SCL002']);
  });

  it.each([
    { ouvrageDepollutionCodes: ['STEU001'], systemeCollecteCodes: [] },
    { ouvrageDepollutionCodes: [], systemeCollecteCodes: ['SCL001'] },
  ])("autorise l'accès si une seule liste contient des codes (%j)", async (droits) => {
    mockMasaProvider.findIntervenantById.mockResolvedValue(makeIntervenant(42, 'SIRET001'));
    mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue(droits);

    const req: Record<string, unknown> = {};
    const context = buildContext({ itvCdn: 42 }, req);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.authorizedSteuCdas).toEqual(droits.ouvrageDepollutionCodes);
    expect(req.authorizedSclCdas).toEqual(droits.systemeCollecteCodes);
  });

  it('appelle findIntervenantById avec le bon itvCdn', async () => {
    mockMasaProvider.findIntervenantById.mockResolvedValue(makeIntervenant(99, 'SIRET999'));
    mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
      ouvrageDepollutionCodes: ['STEU001'],
      systemeCollecteCodes: ['SCL001'],
    });

    const context = buildContext({ itvCdn: 99 }, {});

    await guard.canActivate(context);

    expect(mockMasaProvider.findIntervenantById).toHaveBeenCalledWith(99);
    expect(mockMasaProvider.findVSteuSclItvByItvRfa).toHaveBeenCalledWith('SIRET999');
  });
});
