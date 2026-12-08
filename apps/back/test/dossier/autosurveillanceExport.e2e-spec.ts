import { INestApplication, Module, UnauthorizedException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { createMock } from '@golevelup/ts-jest';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { DataSource } from 'typeorm';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Authentication, type AuthenticatedUser } from '@authentication/authentication';
import { AuthenticationMiddleware } from '@authentication/authentication.middleware';
import { AutosurveillanceExportModule } from '@dossier/autosurveillanceExport/autosurveillanceExport.module';
import { AutosurveillanceExportEntity } from '@dossier/autosurveillanceExport/autosurveillanceExport.entity';
import { CreateAutosurveillanceExport1796688000000 } from '@infra/migrations/1796688000000-CreateAutosurveillanceExport';
import {
  buildRoutePath,
  submitAutosurveillanceExport,
  getAutosurveillanceExportStatus,
  downloadAutosurveillanceExport,
  type RouteBody,
} from '@lib/dossier';
import { MasaModule } from '@masa/masa.module';
import { MasaProvider } from '@masa/masa.provider';
import { SharedModule } from '@shared/shared.module';
import { ROLE, type UserModel } from '@user/user.model';
import { UserGateway } from '@user/user.gateway';
import { UserModule } from '@user/user.module';
import { ConfigServiceTestMock } from '../mock/shared-mocks';
import { getPostgresConnectionUri, startPostgresContainer } from '../testcontainer.config';

const masa = createMock<MasaProvider>();
const auth = createMock<Authentication>();
const findUserBySub = jest.fn<Promise<UserModel | null>, [string]>();

@Module({ providers: [{ provide: MasaProvider, useValue: masa }], exports: [MasaProvider] })
class MasaTestModule {}

@Module({ providers: [{ provide: UserGateway, useValue: { findBySub: findUserBySub } }], exports: [UserGateway] })
class UserTestModule {}

const localUser: AuthenticatedUser = {
  cerbereId: 'owner-subject',
  mel: 'ancien-login@example.test',
  itvCdn: 42,
  isExpertNational: false,
};
const ownerLogin = 'owner@example.test';
const otherLogin = 'other@example.test';
const ownerAgent = {
  agCdn: 83,
  intervenantId: 42,
  principalIdentifiant: 81,
  mail: 'contact@example.test',
  nom: null,
  prenom: null,
};

const form = (): RouteBody<typeof submitAutosurveillanceExport> => ({
  requestId: randomUUID(),
  libelle: 'Export de test',
  typeFlux: 'brut',
  dateDebutPeriode: '2025-01-01',
  dateFinPeriode: '2025-12-31',
  ouvrages: [
    { typeOuvrage: 'steu', codeSandre: 'STEU1' },
    { typeOuvrage: 'scl', codeSandre: 'SCL1' },
  ],
  autosurveillance: true,
  rsde: false,
});

const upstreamPath = '/verseau-api/api/v1/export-xml';
const cookie = 'access_token=owner-session';
const testToken = 'mock-upstream-token';

interface UpstreamCall {
  url?: string;
  headers: IncomingMessage['headers'];
  body?: unknown;
}

describe('Autosurveillance export HTTP lifecycle', () => {
  let app: INestApplication<App>;
  let config: ConfigServiceTestMock;
  let database: DataSource;
  let upstreamBaseUrl: string;
  let upstreamStatus: string;
  let statusId: string | undefined;
  let fileType: string;
  let disposition: string;
  const calls: UpstreamCall[] = [];
  const submissionReplies: number[] = [];
  const fakeUpstream = createServer((req, res) => {
    let bodyText = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      bodyText += chunk;
    });
    req.on('end', () => {
      try {
        const body: unknown = bodyText ? JSON.parse(bodyText) : undefined;
        calls.push({ url: req.url, headers: req.headers, body });
        const upstreamId = req.url?.split('/').at(-2);
        if (req.method === 'POST' && req.url === upstreamPath) {
          res.writeHead(submissionReplies.shift() ?? 200).end();
        } else if (req.url?.endsWith('/status')) {
          const status = {
            exportId: statusId ?? upstreamId,
            status: upstreamStatus,
            timestamp: '2025-12-31T12:00:00Z',
          };
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(status));
        } else if (req.url?.endsWith('/file')) {
          res
            .writeHead(200, { 'Content-Type': fileType, 'Content-Disposition': disposition })
            .end('<Autosurveillance/>');
        } else {
          res.writeHead(404).end();
        }
      } catch {
        res.writeHead(500).end();
      }
    });
  });

  async function createApp(testConfig: ConfigServiceTestMock): Promise<INestApplication<App>> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        SharedModule,
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: getPostgresConnectionUri(),
          entities: [AutosurveillanceExportEntity],
          migrations: [CreateAutosurveillanceExport1796688000000],
          migrationsRun: true,
        }),
        AutosurveillanceExportModule,
      ],
      providers: [AuthenticationMiddleware, { provide: Authentication, useValue: auth }],
    })
      .overrideProvider(ConfigService)
      .useValue(testConfig)
      .overrideModule(MasaModule)
      .useModule(MasaTestModule)
      .overrideModule(UserModule)
      .useModule(UserTestModule)
      .compile();
    const application = moduleRef.createNestApplication({ logger: false });
    application.use(cookieParser());
    const middleware = moduleRef.get(AuthenticationMiddleware);
    application.use(middleware.use.bind(middleware));
    application.setGlobalPrefix('api');
    await application.init();
    return application;
  }

  beforeAll(async () => {
    await startPostgresContainer();
    fakeUpstream.listen(0, '127.0.0.1');
    await once(fakeUpstream, 'listening');
    const address = fakeUpstream.address();
    if (!address || typeof address === 'string') {
      throw new Error('Fake upstream failed to listen');
    }

    upstreamBaseUrl = `http://127.0.0.1:${address.port}/verseau-api/`;
    config = new ConfigServiceTestMock({
      VERSEAU_EXPORT_BASE_URL: upstreamBaseUrl,
      VERSEAU_EXPORT_TOKEN: testToken,
    });
    app = await createApp(config);
    database = app.get(DataSource);
  });

  beforeEach(() => {
    calls.length = 0;
    submissionReplies.length = 0;
    upstreamStatus = 'En cours de traitement';
    statusId = undefined;
    fileType = 'application/xml';
    disposition = `attachment; filename*=UTF-8''export-%C3%A9.xml`;
    findUserBySub
      .mockReset()
      .mockImplementation((sub) =>
        Promise.resolve(createMock<UserModel>({ sub, email: sub === localUser.cerbereId ? ownerLogin : otherLogin })),
      );
    auth.validateToken.mockImplementation((token) => {
      if (token === 'other-session') {
        return Promise.resolve({ ...localUser, cerbereId: 'different-subject' });
      }
      if (token === 'owner-session') {
        return Promise.resolve(localUser);
      }
      return Promise.reject(new UnauthorizedException());
    });
    masa.findIntervenantById.mockResolvedValue({ intervenantId: 42, intervenantSiret: '12345678901234' });
    masa.findVSteuSclItvByItvRfa.mockResolvedValue({
      ouvrageDepollutionCodes: ['STEU1'],
      systemeCollecteCodes: ['SCL1'],
    });
    masa.findAgentByOrionLogin.mockImplementation((login) => {
      if (login === ownerLogin) {
        return Promise.resolve(ownerAgent);
      }
      if (login === otherLogin) {
        return Promise.resolve({ ...ownerAgent, agCdn: 95, principalIdentifiant: 91 });
      }
      return Promise.resolve(null);
    });
    masa.findRolesByPrCdn.mockImplementation((principalIdentifiant) =>
      Promise.resolve([{ principalIdentifiant, roleOrionId: ROLE.DEPOSANT }]),
    );
  });

  afterAll(async () => {
    await app?.close();
    if (fakeUpstream.listening) {
      fakeUpstream.close();
      await once(fakeUpstream, 'close');
    }
  });

  const submit = (body: object, session = cookie, application = app) =>
    request(application.getHttpServer())
      .post(`/api${submitAutosurveillanceExport.path}`)
      .set('Cookie', session)
      .send(body);
  const getStatus = (exportId: string, session = cookie, application = app) =>
    request(application.getHttpServer())
      .get(`/api${buildRoutePath(getAutosurveillanceExportStatus, { params: { exportId } })}`)
      .set('Cookie', session);
  const getFile = (exportId: string, session = cookie, application = app) =>
    request(application.getHttpServer())
      .get(`/api${buildRoutePath(downloadAutosurveillanceExport, { params: { exportId } })}`)
      .set('Cookie', session);

  async function submitExport(body = form(), application = app): Promise<string> {
    const response = await submit(body, cookie, application).expect(202);
    return submitAutosurveillanceExport.response.parse(response.body).exportId;
  }

  it('submits the provisional JSON with only server credentials, polls, then downloads the authorized file', async () => {
    const body = form();
    const exportId = await submitExport(body);
    expect(exportId).not.toBe(body.requestId);
    expect(calls[0]).toMatchObject({
      url: upstreamPath,
      headers: { authorization: `Bearer ${testToken}`, 'content-type': 'application/json' },
      body: {
        exportId,
        libelle: body.libelle,
        agCdn: '83',
        typeFlux: 'BRUT',
        dateDebutPeriode: body.dateDebutPeriode,
        dateFinPeriode: body.dateFinPeriode,
        listeOuvrages: [
          { typeOuvrage: 'STEU', codeSandre: 'STEU1' },
          { typeOuvrage: 'SCL', codeSandre: 'SCL1' },
        ],
        autosurveillance: 'true',
        RSDE: 'false',
      },
    });
    expect(await submitExport(body)).toBe(exportId);
    expect(calls).toHaveLength(1);
    await submit({ ...body, libelle: 'Différent' }).expect(409);
    await getStatus(exportId).expect(200, { exportId, status: 'pending' }).expect('Cache-Control', 'private, no-store');
    await getFile(exportId).expect(409).expect('Cache-Control', 'private, no-store');
    expect(calls.map(({ url }) => url)).not.toContain(`${upstreamPath}/${exportId}/file`);

    upstreamStatus = 'Terminé';
    await getStatus(exportId).expect(200, { exportId, status: 'ready' });
    await getFile(exportId)
      .expect(200, '<Autosurveillance/>')
      .expect('Content-Type', /application\/xml/)
      .expect('Content-Disposition', /filename\*=UTF-8''export-%C3%A9\.xml/)
      .expect('Access-Control-Expose-Headers', 'Content-Disposition')
      .expect('Cache-Control', 'private, no-store');
    for (const call of calls) {
      expect(call.headers.authorization).toBe(`Bearer ${testToken}`);
      expect(call.headers.cookie).toBeUndefined();
    }
  });

  it('downloads a marked XML fixture in mock mode without a base URL, a token or an upstream call', async () => {
    const mockApp = await createApp(
      new ConfigServiceTestMock({
        VERSEAU_API_MOCK: 'true',
        VERSEAU_EXPORT_TOKEN: '',
      }),
    );
    try {
      const body = form();
      const exportId = await submitExport(body, mockApp);
      expect(await submitExport(body, mockApp)).toBe(exportId);
      await getStatus(exportId, cookie, mockApp).expect(200, { exportId, status: 'ready' });
      await getFile(exportId, 'access_token=other-session', mockApp).expect(404);
      await getFile(exportId, cookie, mockApp)
        .expect(200, '<?xml version="1.0" encoding="UTF-8"?>\n<Autosurveillance mock="true"/>\n')
        .expect('Content-Type', /application\/xml/)
        .expect('Content-Disposition', new RegExp(`^attachment; filename="?autosurveillance-mock-${exportId}\\.xml"?$`))
        .expect('Cache-Control', 'private, no-store');
      expect(calls).toHaveLength(0);
    } finally {
      await mockApp.close();
    }
  });

  it('retries the same server-generated UUID and treats upstream 202 as already submitted', async () => {
    submissionReplies.push(500, 202);
    const body = form();
    await submit(body).expect(502);
    const exportId = await submitExport(body);
    expect(calls.map((call) => call.body)).toEqual([
      expect.objectContaining({ exportId, agCdn: '83' }),
      expect.objectContaining({ exportId, agCdn: '83' }),
    ]);
  });

  it('reserves one export ID for concurrent attempts with the same request ID', async () => {
    const body = form();
    const [first, second] = await Promise.all([submitExport(body), submitExport(body)]);
    expect(first).toBe(second);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.body).toEqual(expect.objectContaining({ exportId: first }));
    }
  });

  it('enforces the current type-specific ouvrage scope and owner on submit, status and file', async () => {
    await submit(form(), '').expect(401);
    await submit({ ...form(), ouvrages: [{ typeOuvrage: 'steu', codeSandre: 'SCL1' }] }).expect(403);
    await submit({ ...form(), typeFlux: 'qualifie' }).expect(403);
    expect(calls).toHaveLength(0);

    const exportId = await submitExport();
    await getStatus(exportId, 'access_token=other-session').expect(404);
    await getFile(exportId, 'access_token=other-session').expect(404);
    await getStatus(randomUUID()).expect(404);
    masa.findVSteuSclItvByItvRfa.mockResolvedValueOnce({
      ouvrageDepollutionCodes: ['STEU1'],
      systemeCollecteCodes: [],
    });
    await getFile(exportId).expect(403);
    masa.findAgentByOrionLogin.mockResolvedValueOnce({
      ...ownerAgent,
      principalIdentifiant: 82,
    });
    await getStatus(exportId).expect(404);
    masa.findAgentByOrionLogin.mockResolvedValueOnce({ ...ownerAgent, agCdn: 95 });
    await getFile(exportId).expect(404);
    await database.getRepository(AutosurveillanceExportEntity).update(exportId, { expiresAt: new Date(0) });
    await getStatus(exportId).expect(404);
    expect(calls).toHaveLength(1);
  });

  it('allows qualified data in scope and rechecks the expert role when downloading', async () => {
    masa.findRolesByPrCdn.mockResolvedValueOnce([
      { principalIdentifiant: 81, roleOrionId: ROLE.EXPERT_BASSIN_VERSEAU },
    ]);
    const exportId = await submitExport({ ...form(), typeFlux: 'qualifie', rsde: true });
    expect(calls[0]?.body).toMatchObject({ typeFlux: 'QUALIFIE', RSDE: 'true' });
    await getFile(exportId).expect(403);
    expect(calls).toHaveLength(1);
  });

  it('uses the AG code for each authenticated subject’s current local account', async () => {
    const body = form();
    const ownerExportId = await submitExport(body);
    const otherExport = await submit(body, 'access_token=other-session').expect(202);
    const { exportId: otherExportId } = submitAutosurveillanceExport.response.parse(otherExport.body);
    expect(otherExportId).not.toBe(ownerExportId);
    expect(calls.map(({ body }) => body)).toEqual([
      expect.objectContaining({ exportId: ownerExportId, agCdn: '83' }),
      expect.objectContaining({ exportId: otherExportId, agCdn: '95' }),
    ]);
    expect(findUserBySub).toHaveBeenNthCalledWith(1, localUser.cerbereId);
    expect(findUserBySub).toHaveBeenNthCalledWith(2, 'different-subject');
    await submit({ ...form(), agCdn: 95 }).expect(400);
    expect(calls).toHaveLength(2);
  });

  it('denies missing or ambiguous agent associations without sending an export', async () => {
    findUserBySub.mockResolvedValueOnce(null);
    await submit(form()).expect(403);
    masa.findAgentByOrionLogin.mockResolvedValueOnce(null);
    await submit(form()).expect(403);
    masa.findAgentByOrionLogin.mockRejectedValueOnce(new Error('DUPLICATE_LOGIN'));
    await submit(form())
      .expect(403)
      .expect(({ body }) => {
        expect(body).toMatchObject({ message: 'Votre compte Verseau est associé à plusieurs agents.' });
      });
    masa.findAgentByOrionLogin.mockResolvedValueOnce({ ...ownerAgent, agCdn: 0 });
    await submit(form()).expect(403);
    expect(calls).toHaveLength(0);
  });

  it('does not resubmit a reservation after an AG reassignment or if the original AG was not recorded', async () => {
    const body = form();
    submissionReplies.push(500);
    await submit(body).expect(502);
    masa.findAgentByOrionLogin.mockResolvedValueOnce({ ...ownerAgent, agCdn: 95 });
    await submit(body).expect(409);

    const { requestId, ...legacyForm } = form();
    const legacyId = randomUUID();
    const jobs = database.getRepository(AutosurveillanceExportEntity);
    await jobs.insert({
      id: legacyId,
      cerbereId: localUser.cerbereId,
      itvCdn: ownerAgent.intervenantId,
      principalId: ownerAgent.principalIdentifiant,
      requestId,
      form: legacyForm,
      expiresAt: new Date(Date.now() + 60_000),
      submitted: false,
    });
    await submit({ requestId, ...legacyForm }).expect(409);
    expect(calls).toHaveLength(1);

    await jobs.update(legacyId, { submitted: true });
    expect(await submitExport({ requestId, ...legacyForm })).toBe(legacyId);
    expect(calls).toHaveLength(1);
    await getStatus(legacyId, 'access_token=other-session').expect(404);
    await getStatus(legacyId).expect(200, { exportId: legacyId, status: 'pending' });
  });

  it.each([null, '  '])('reports 503 without an upstream call when the base URL is %j', async (baseUrl) => {
    config.set('VERSEAU_EXPORT_BASE_URL', baseUrl);
    const upstreamFetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected upstream fetch'));
    try {
      await submit(form())
        .expect(503)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            message: 'Le téléchargement des données d’autosurveillance n’est pas configuré.',
          });
        });
      expect(upstreamFetch).not.toHaveBeenCalled();
    } finally {
      upstreamFetch.mockRestore();
      config.set('VERSEAU_EXPORT_BASE_URL', upstreamBaseUrl);
    }
  });

  it.each([null, '', '  '])('reports 503 without an upstream call when the token is %j', async (token) => {
    config.set('VERSEAU_EXPORT_TOKEN', token);
    try {
      await submit(form())
        .expect(503)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            message: 'Le téléchargement des données d’autosurveillance n’est pas configuré.',
          });
        });
      expect(calls).toHaveLength(0);
      expect(findUserBySub).not.toHaveBeenCalled();
    } finally {
      config.set('VERSEAU_EXPORT_TOKEN', testToken);
    }
  });

  it('fails closed on upstream errors, unknown or mismatched status, and non-file media', async () => {
    submissionReplies.push(401, 422);
    await submit(form()).expect(503);
    await submit(form()).expect(422);
    await submit({ ...form(), dateFinPeriode: '2025-01-01' }).expect(400);
    const exportId = await submitExport();
    upstreamStatus = 'Erreur';
    await getStatus(exportId).expect(200, { exportId, status: 'failed' });
    upstreamStatus = 'Unexpected state';
    await getStatus(exportId).expect(502);
    upstreamStatus = 'READY';
    statusId = randomUUID();
    await getFile(exportId).expect(502);
    statusId = undefined;
    fileType = 'text/html';
    await getFile(exportId).expect(502);
    fileType = 'application/xml';
    disposition = 'attachment; filename="command.exe"';
    await getFile(exportId)
      .expect(200)
      .expect('Content-Disposition', new RegExp(`^attachment; filename="?autosurveillance-${exportId}\\.xml"?$`));
  });
});
