import { Global, INestApplication, Module, UnauthorizedException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { createMock } from '@golevelup/ts-jest';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { DataSource } from 'typeorm';
import { ulid } from 'ulid';
import { PgBoss } from 'pg-boss';
import { ClsModule } from 'nestjs-cls';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Authentication, type AuthenticatedUser } from '@authentication/authentication';
import { AuthenticationMiddleware } from '@authentication/authentication.middleware';
import { AutosurveillanceExportModule } from '@dossier/autosurveillanceExport/autosurveillanceExport.module';
import { AutosurveillanceExportEntity } from '@dossier/autosurveillanceExport/autosurveillanceExport.entity';
import type { ExportJobData } from '@dossier/autosurveillanceExport/autosurveillanceExport.gateway';
import { AutosurveillanceExportPersistenceModule } from '@dossier/autosurveillanceExport/autosurveillanceExportPersistence.module';
import { verseauExportFactory } from '@dossier/autosurveillanceExport/verseauExport.factory';
import { ControleEntity } from '@dossier/controle/controle.entity';
import { DepotEntity } from '@dossier/depot/depot.entity';
import { MasaEntity } from '@dossier/masa/masa.entity';
import { DatabaseModule } from '@database/database.module';
import { CreateAutosurveillanceExport1796688000000 } from '@infra/migrations/1796688000000-CreateAutosurveillanceExport';
import { ProcessAutosurveillanceExportsInWorker1796774400000 } from '@infra/migrations/1796774400000-ProcessAutosurveillanceExportsInWorker';
import { PGBOSS, QueueGateway, QueueName, resolveQueueName, type Queue } from '@queue/queue';
import { QueueModule } from '@queue/queue.module';
import { S3 } from '@s3/s3';
import { AutosurveillanceExportProcessorService } from '@worker/autosurveillanceExport/autosurveillanceExportProcessor.service';
import {
  buildRoutePath,
  submitAutosurveillanceExport,
  getAutosurveillanceExportStatus,
  downloadAutosurveillanceExport,
  listAutosurveillanceExports,
  type RouteBody,
} from '@lib/dossier';
import { MasaModule } from '@masa/masa.module';
import { MasaProvider } from '@masa/masa.provider';
import { SharedModule } from '@shared/shared.module';
import { UserEntity } from '@user/user.entity';
import { ROLE, type UserModel } from '@user/user.model';
import { UserGateway } from '@user/user.gateway';
import { UserModule } from '@user/user.module';
import { ConfigServiceTestMock, S3TestMock } from '../mock/shared-mocks';
import { getPostgresConnectionUri, startPostgresContainer } from '../testcontainer.config';

const masa = createMock<MasaProvider>();
const auth = createMock<Authentication>();
const findUserBySub = jest.fn<Promise<UserModel | null>, [string]>();
const s3 = new S3TestMock();
const queuePrefix = 'xml_test';
const userEntities = [UserEntity, DepotEntity, ControleEntity, MasaEntity];

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        url: getPostgresConnectionUri(),
        entities: [AutosurveillanceExportEntity, ...userEntities],
        migrations: [CreateAutosurveillanceExport1796688000000, ProcessAutosurveillanceExportsInWorker1796774400000],
      }),
    }),
  ],
})
class ExportTestDatabaseModule {}

@Global()
@Module({
  imports: [QueueModule, ClsModule.forRoot({ global: true }), SharedModule],
  providers: [{ provide: S3, useValue: s3 }],
  exports: [QueueModule, S3],
})
class ExportTestInfraModule {}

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
const ownerUser = Object.assign(new UserEntity(), { sub: localUser.cerbereId, email: ownerLogin });
const otherUser = Object.assign(new UserEntity(), { sub: 'different-subject', email: otherLogin });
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
const testApiKey = 'mock-upstream-api-key';

interface UpstreamCall {
  url?: string;
  headers: IncomingMessage['headers'];
  body?: unknown;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

describe('Autosurveillance export HTTP lifecycle', () => {
  let app: INestApplication<App>;
  let worker: TestingModule;
  let boss: PgBoss;
  let config: ConfigServiceTestMock;
  let database: DataSource;
  let upstreamBaseUrl: string;
  let upstreamStatus: string;
  let statusId: string | undefined;
  let fileType: string;
  let disposition: string;
  const calls: UpstreamCall[] = [];
  const submissionReplies: number[] = [];
  const legacyRequests = [false, true].map((submitted) => ({
    submitted,
    id: ulid().toLowerCase(),
    verseauExportId: randomUUID(),
    ...form(),
  }));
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
        ExportTestInfraModule,
        AutosurveillanceExportModule,
      ],
      providers: [AuthenticationMiddleware, { provide: Authentication, useValue: auth }],
    })
      .overrideProvider(ConfigService)
      .useValue(testConfig)
      .overrideModule(DatabaseModule)
      .useModule(ExportTestDatabaseModule)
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

  async function createWorker(testConfig: ConfigServiceTestMock): Promise<TestingModule> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ExportTestInfraModule,
        AutosurveillanceExportPersistenceModule,
      ],
      providers: [AutosurveillanceExportProcessorService, verseauExportFactory],
    })
      .overrideProvider(ConfigService)
      .useValue(testConfig)
      .overrideModule(DatabaseModule)
      .useModule(ExportTestDatabaseModule)
      .compile();
    return moduleRef.init();
  }

  function makeConfig(values: Record<string, string>) {
    return new ConfigServiceTestMock({
      DATABASE_URL: getPostgresConnectionUri(),
      QUEUE_PREFIX: queuePrefix,
      ...values,
    });
  }

  type ProcessorQueue = Parameters<AutosurveillanceExportProcessorService['process']>[0];

  async function runJob(name: ProcessorQueue, context = worker) {
    const queueName = resolveQueueName(name, queuePrefix);
    const queue = context.get<PgBoss>(PGBOSS);
    const [job] = await queue.fetch<ExportJobData>(queueName, { includeMetadata: true, ignoreStartAfter: true });
    if (!job) {
      throw new Error(`Missing job in ${queueName}`);
    }
    try {
      await context.get(AutosurveillanceExportProcessorService).process(name, job);
    } catch (error) {
      await queue.fail(queueName, [job.id], { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    await queue.complete(queueName, [job.id]);
    return job;
  }

  beforeAll(async () => {
    await startPostgresContainer();
    const legacyDatabase = await new DataSource({
      type: 'postgres',
      url: getPostgresConnectionUri(),
      entities: userEntities,
      synchronize: true,
      migrations: [CreateAutosurveillanceExport1796688000000],
    }).initialize();
    try {
      await legacyDatabase.getRepository(UserEntity).save([ownerUser, otherUser]);
      await legacyDatabase.runMigrations();
      for (const { id, verseauExportId, submitted, requestId, ...legacyForm } of legacyRequests) {
        await legacyDatabase.query(
          `INSERT INTO autosurveillance_export
            (id, verseau_export_id, user_id, request_id, form, expires_at, submitted)
            VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            id,
            verseauExportId,
            ownerUser.id,
            requestId,
            { ...legacyForm, agCdn: ownerAgent.agCdn },
            new Date(Date.now() + 60 * 60 * 1_000),
            submitted,
          ],
        );
      }
    } finally {
      await legacyDatabase.destroy();
    }
    fakeUpstream.listen(0, '127.0.0.1');
    await once(fakeUpstream, 'listening');
    const address = fakeUpstream.address();
    if (!address || typeof address === 'string') {
      throw new Error('Fake upstream failed to listen');
    }

    upstreamBaseUrl = `http://127.0.0.1:${address.port}/verseau-api/`;
    config = makeConfig({
      VERSEAU_EXPORT_BASE_URL: upstreamBaseUrl,
      X_GRAVITEE_API_KEY: testApiKey,
    });
    app = await createApp(config);
    database = app.get(DataSource);
    await database.runMigrations();
    worker = await createWorker(config);
    boss = app.get<PgBoss>(PGBOSS);
  });

  beforeEach(async () => {
    await boss.deleteAllJobs();
    s3.reset();
    calls.length = 0;
    submissionReplies.length = 0;
    upstreamStatus = 'En cours de traitement';
    statusId = undefined;
    fileType = 'application/xml';
    disposition = `attachment; filename*=UTF-8''export-%C3%A9.xml`;
    findUserBySub
      .mockReset()
      .mockImplementation((sub) => Promise.resolve([ownerUser, otherUser].find((user) => user.sub === sub) ?? null));
    auth.validateToken.mockImplementation((token) => {
      if (token === 'other-session') {
        return Promise.resolve({ ...localUser, cerbereId: otherUser.sub });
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
    await worker?.close();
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

  async function getVerseauExportId(id: string): Promise<string> {
    const job = await database.getRepository(AutosurveillanceExportEntity).findOneByOrFail({ id });
    return job.verseauExportId;
  }

  it('paginates only the current owner’s unexpired and accessible exports without calling Verseau 1', async () => {
    const jobs = database.getRepository(AutosurveillanceExportEntity);
    const { requestId, ...criteria } = form();
    const now = Date.now();
    const ready = {
      id: ulid().toLowerCase(),
      verseauExportId: randomUUID(),
      requestId,
      userId: otherUser.id,
      expiresAt: new Date(now + 120_000),
      status: 'ready',
      form: { ...criteria, libelle: 'Export prêt', agCdn: 95 },
      file: { objectKey: 'exports/example.xml', filename: 'example.xml', type: 'application/xml' },
    } satisfies Partial<AutosurveillanceExportEntity>;
    const pending = {
      ...ready,
      id: ulid().toLowerCase(),
      verseauExportId: randomUUID(),
      requestId: randomUUID(),
      expiresAt: new Date(now + 60_000),
      status: 'pending',
      form: { ...criteria, libelle: 'Export en cours', agCdn: 95 },
      file: null,
    } satisfies Partial<AutosurveillanceExportEntity>;
    const hidden = [
      { expiresAt: new Date(now - 1) },
      { userId: ownerUser.id },
      { form: { ...ready.form, typeFlux: 'qualifie' as const } },
      { form: { ...ready.form, ouvrages: [{ typeOuvrage: 'steu' as const, codeSandre: 'SCL1' }] } },
    ].map((fields) => ({
      ...ready,
      id: ulid().toLowerCase(),
      verseauExportId: randomUUID(),
      requestId: randomUUID(),
      ...fields,
    }));
    const rows = [ready, pending, ...hidden];
    await jobs.insert(rows);

    const list = (page: number, session = 'access_token=other-session') =>
      request(app.getHttpServer())
        .get(`/api${listAutosurveillanceExports.path}`)
        .query({ page, pageSize: 1 })
        .set('Cookie', session);
    try {
      await list(1, '').expect(401);
      await list(0).expect(400);
      await list(1)
        .expect(200, {
          data: [
            {
              exportId: ready.id,
              libelle: ready.form.libelle,
              dateDebutPeriode: criteria.dateDebutPeriode,
              dateFinPeriode: criteria.dateFinPeriode,
              status: 'ready',
              expiresAt: ready.expiresAt.toISOString(),
            },
          ],
          total: 2,
          page: 1,
          pageSize: 1,
        })
        .expect('Cache-Control', 'private, no-store');
      const secondPage = await list(2).expect(200);
      expect(listAutosurveillanceExports.response.parse(secondPage.body)).toMatchObject({
        data: [{ exportId: pending.id, status: 'pending' }],
        total: 2,
        page: 2,
      });
      await list(3).expect(200, { data: [], total: 2, page: 3, pageSize: 1 });
      masa.findVSteuSclItvByItvRfa.mockResolvedValueOnce({
        ouvrageDepollutionCodes: ['STEU1'],
        systemeCollecteCodes: [],
      });
      await list(1).expect(200, { data: [], total: 0, page: 1, pageSize: 1 });
      expect(calls).toHaveLength(0);
    } finally {
      await jobs.delete(rows.map(({ id }) => id));
    }
  });

  it('serves local state while the worker starts, polls, and stores the file', async () => {
    const body = form();
    const exportId = await submitExport(body);
    const verseauExportId = await getVerseauExportId(exportId);
    expect(exportId).not.toBe(body.requestId);
    expect(exportId).toBe(exportId.toLowerCase());
    expect(verseauExportId).not.toBe(body.requestId);
    expect(await submitExport(body)).toBe(exportId);
    await submit({ ...body, libelle: 'Différent' }).expect(409);
    await getStatus(exportId).expect(200, { exportId, status: 'pending' }).expect('Cache-Control', 'private, no-store');
    await getFile(exportId).expect(409).expect('Cache-Control', 'private, no-store');
    expect(calls).toHaveLength(0);

    const startJob = await runJob(QueueName.start_export_xml);
    expect(startJob.data.exportId).toBe(exportId);
    expect(calls[0]).toMatchObject({
      url: upstreamPath,
      headers: { 'x-gravitee-api-key': testApiKey, 'content-type': 'application/json' },
      body: {
        exportId: verseauExportId,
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
    await worker.get(AutosurveillanceExportProcessorService).process(QueueName.start_export_xml, startJob);
    expect(calls).toHaveLength(1);
    const firstPoll = await runJob(QueueName.poll_export_xml);
    expect(firstPoll.startAfter.getTime()).toBeGreaterThan(firstPoll.createdOn.getTime());
    await getStatus(exportId).expect(200, { exportId, status: 'pending' });
    expect(calls.map(({ url }) => url)).toEqual([upstreamPath, `${upstreamPath}/${verseauExportId}/status`]);

    upstreamStatus = 'Terminé';
    const uploadStarted = deferred();
    const uploadGate = deferred();
    const store = s3.uploadStream.bind(s3) as S3TestMock['uploadStream'];
    const upload = jest.spyOn(s3, 'uploadStream').mockImplementationOnce(async (...args) => {
      uploadStarted.resolve();
      await uploadGate.promise;
      return store(...args);
    });
    const poll = runJob(QueueName.poll_export_xml);
    try {
      await Promise.race([uploadStarted.promise, poll]);
      await getStatus(exportId).expect(200, { exportId, status: 'pending' });
      await getFile(exportId).expect(409);
    } finally {
      uploadGate.resolve();
      await poll;
      upload.mockRestore();
    }
    const upstreamCallCount = calls.length;
    expect(calls.at(-1)?.url).toBe(`${upstreamPath}/${verseauExportId}/file`);
    await getStatus(exportId).expect(200, { exportId, status: 'ready' });
    await getFile(exportId)
      .expect(200, '<Autosurveillance/>')
      .expect('Content-Type', /application\/xml/)
      .expect('Content-Disposition', /filename\*=UTF-8''export-%C3%A9\.xml/)
      .expect('Access-Control-Expose-Headers', 'Content-Disposition')
      .expect('Cache-Control', 'private, no-store');
    expect(calls).toHaveLength(upstreamCallCount);
    for (const call of calls) {
      expect(call.headers['x-gravitee-api-key']).toBe(testApiKey);
      expect(call.headers.authorization).toBeUndefined();
      expect(call.headers.cookie).toBeUndefined();
    }
    const jobs = database.getRepository(AutosurveillanceExportEntity);
    const stored = await jobs.findOneByOrFail({ id: exportId });
    expect(stored.createdAt).toBeInstanceOf(Date);
    expect(stored.updatedAt).toBeInstanceOf(Date);
    expect(stored.file?.objectKey).toBe(`autosurveillance-exports/${exportId}`);
    expect(s3.hasFile(stored.file!.objectKey)).toBe(true);
    await jobs.update(exportId, { expiresAt: new Date(0) });
    await getFile(exportId).expect(404);
    await runJob(QueueName.cleanup_export_xml);
    expect(s3.hasFile(stored.file!.objectKey)).toBe(false);
    expect(await jobs.findOneBy({ id: exportId })).toBeNull();
  });

  it('downloads a marked XML fixture in mock mode without a base URL, an API key or an upstream call', async () => {
    const mockConfig = makeConfig({ VERSEAU_API_MOCK: 'true' });
    const mockApp = await createApp(mockConfig);
    const mockWorker = await createWorker(mockConfig);
    try {
      const body = form();
      const exportId = await submitExport(body, mockApp);
      const verseauExportId = await getVerseauExportId(exportId);
      expect(await submitExport(body, mockApp)).toBe(exportId);
      await runJob(QueueName.start_export_xml, mockWorker);
      await runJob(QueueName.poll_export_xml, mockWorker);
      await getStatus(exportId, cookie, mockApp).expect(200, { exportId, status: 'ready' });
      await getFile(exportId, 'access_token=other-session', mockApp).expect(404);
      await getFile(exportId, cookie, mockApp)
        .expect(200, '<?xml version="1.0" encoding="UTF-8"?>\n<Autosurveillance mock="true"/>\n')
        .expect('Content-Type', /application\/xml/)
        .expect(
          'Content-Disposition',
          new RegExp(`^attachment; filename="?autosurveillance-mock-${verseauExportId}\\.xml"?$`),
        )
        .expect('Cache-Control', 'private, no-store');
      expect(calls).toHaveLength(0);
    } finally {
      await mockWorker.close();
      await mockApp.close();
    }
  });

  it('retries the same server-generated UUID and treats upstream 202 as already submitted', async () => {
    submissionReplies.push(500, 202);
    const body = form();
    const exportId = await submitExport(body);
    const verseauExportId = await getVerseauExportId(exportId);
    await expect(runJob(QueueName.start_export_xml)).rejects.toMatchObject({ status: 502 });
    await getStatus(exportId).expect(200, { exportId, status: 'pending' });
    expect(await submitExport(body)).toBe(exportId);
    await runJob(QueueName.start_export_xml);
    expect(calls.map((call) => call.body)).toEqual([
      expect.objectContaining({ exportId: verseauExportId, agCdn: '83' }),
      expect.objectContaining({ exportId: verseauExportId, agCdn: '83' }),
    ]);
  });

  it('reserves one export ID for concurrent attempts with the same request ID', async () => {
    const body = form();
    const [first, second] = await Promise.all([submitExport(body), submitExport(body)]);
    expect(first).toBe(second);
    expect(calls).toHaveLength(0);
    await runJob(QueueName.start_export_xml);
    await expect(runJob(QueueName.start_export_xml)).rejects.toThrow('Missing job');
    expect(calls.map(({ body }) => body)).toEqual([
      expect.objectContaining({ exportId: await getVerseauExportId(first) }),
    ]);
  });

  it('rolls back the reservation and the start job if publication fails', async () => {
    const queue = app.get<Queue>(QueueGateway);
    const send = queue.send.bind(queue) as Queue['send'];
    const sendSpy = jest
      .spyOn(queue, 'send')
      .mockImplementationOnce((name, data, options) => send(name, data, options))
      .mockRejectedValueOnce(new Error('Queue unavailable'));
    const body = form();
    try {
      await submit(body).expect(500);
      await expect(runJob(QueueName.start_export_xml)).rejects.toThrow('Missing job');
      expect(
        await database.getRepository(AutosurveillanceExportEntity).findOneBy({ requestId: body.requestId }),
      ).toBeNull();
    } finally {
      sendSpy.mockRestore();
    }
    await submitExport(body);
    await runJob(QueueName.start_export_xml);
  });

  it('enforces the current type-specific ouvrage scope and owner on submit, status and file', async () => {
    await submit(form(), '').expect(401);
    await submit({ ...form(), ouvrages: [{ typeOuvrage: 'steu', codeSandre: 'SCL1' }] }).expect(403);
    await submit({ ...form(), typeFlux: 'qualifie' }).expect(403);
    expect(calls).toHaveLength(0);

    const exportId = await submitExport();
    await getStatus(exportId, 'access_token=other-session').expect(404);
    await getFile(exportId, 'access_token=other-session').expect(404);
    await getStatus(ulid().toLowerCase()).expect(404);
    await getStatus(randomUUID()).expect(400);
    masa.findVSteuSclItvByItvRfa.mockResolvedValueOnce({
      ouvrageDepollutionCodes: ['STEU1'],
      systemeCollecteCodes: [],
    });
    await getFile(exportId).expect(403);
    await database.getRepository(AutosurveillanceExportEntity).update(exportId, { expiresAt: new Date(0) });
    await getStatus(exportId).expect(404);
    expect(calls).toHaveLength(0);
  });

  it('allows qualified data in scope and rechecks the expert role when downloading', async () => {
    masa.findRolesByPrCdn.mockResolvedValueOnce([
      { principalIdentifiant: 81, roleOrionId: ROLE.EXPERT_BASSIN_VERSEAU },
    ]);
    const exportId = await submitExport({ ...form(), typeFlux: 'qualifie', rsde: true });
    await runJob(QueueName.start_export_xml);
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
    await runJob(QueueName.start_export_xml);
    await runJob(QueueName.start_export_xml);
    expect(calls.map(({ body }) => body)).toEqual([
      expect.objectContaining({ exportId: await getVerseauExportId(ownerExportId), agCdn: '83' }),
      expect.objectContaining({ exportId: await getVerseauExportId(otherExportId), agCdn: '95' }),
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

  it('keeps old exports accessible after an affiliation change without changing the reserved AG', async () => {
    const body = form();
    const exportId = await submitExport(body);
    const newIntervenantId = 43;
    auth.validateToken.mockResolvedValue({ ...localUser, itvCdn: newIntervenantId });
    masa.findIntervenantById.mockResolvedValue({
      intervenantId: newIntervenantId,
      intervenantSiret: '12345678901235',
    });
    masa.findAgentByOrionLogin.mockResolvedValue({
      ...ownerAgent,
      agCdn: 95,
      intervenantId: newIntervenantId,
      principalIdentifiant: 82,
    });
    expect(await submitExport(body)).toBe(exportId);
    await runJob(QueueName.start_export_xml);
    expect(calls.map(({ body }) => body)).toEqual([
      expect.objectContaining({ exportId: await getVerseauExportId(exportId), agCdn: '83' }),
    ]);
    upstreamStatus = 'Terminé';
    await runJob(QueueName.poll_export_xml);

    await getStatus(exportId).expect(200, { exportId, status: 'ready' });
    await getFile(exportId).expect(200, '<Autosurveillance/>');
    const response = await request(app.getHttpServer())
      .get(`/api${listAutosurveillanceExports.path}`)
      .set('Cookie', cookie)
      .expect(200);
    expect(listAutosurveillanceExports.response.parse(response.body).data).toContainEqual(
      expect.objectContaining({ exportId, status: 'ready' }),
    );
  });

  it('exposes legacy reservations as failed without resubmitting them, regardless of submit state', async () => {
    for (const { id, verseauExportId: _verseauExportId, submitted: _submitted, ...body } of legacyRequests) {
      await getStatus(id, 'access_token=other-session').expect(404);
      await getStatus(id).expect(200, { exportId: id, status: 'failed' });
      await getFile(id).expect(409);
      expect(await submitExport(body)).toBe(id);
    }
    await expect(runJob(QueueName.start_export_xml)).rejects.toThrow('Missing job');
    expect(calls).toHaveLength(0);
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

  it('persists rejected criteria and an upstream failed status', async () => {
    submissionReplies.push(422);
    const rejectedId = await submitExport();
    await runJob(QueueName.start_export_xml);
    await getStatus(rejectedId).expect(200, { exportId: rejectedId, status: 'failed' });

    const exportId = await submitExport();
    await runJob(QueueName.start_export_xml);
    upstreamStatus = 'Erreur';
    await runJob(QueueName.poll_export_xml);
    await getStatus(exportId).expect(200, { exportId, status: 'failed' });
    await expect(runJob(QueueName.poll_export_xml)).rejects.toThrow('Missing job');
    const verseauExportId = await getVerseauExportId(exportId);
    expect(calls.map(({ url }) => url)).not.toContain(`${upstreamPath}/${verseauExportId}/file`);
  });

  it('finalizes exhausted storage retries without exposing a file', async () => {
    const exportId = await submitExport();
    await runJob(QueueName.start_export_xml);
    upstreamStatus = 'READY';
    const upload = jest.spyOn(s3, 'uploadStream').mockRejectedValue(new Error('S3 temporarily unavailable'));
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        await expect(runJob(QueueName.poll_export_xml)).rejects.toThrow('S3 temporarily unavailable');
      }
      await getStatus(exportId).expect(200, { exportId, status: 'pending' });
      await runJob(QueueName.finalize_export_xml_failure);
      await getStatus(exportId).expect(200, { exportId, status: 'failed' });
      await getFile(exportId).expect(409);
    } finally {
      upload.mockRestore();
    }
  });

  it('retries unknown or mismatched status and non-file media, and sanitizes the stored filename', async () => {
    await submit({ ...form(), dateFinPeriode: '2025-01-01' }).expect(400);
    const exportId = await submitExport();
    await runJob(QueueName.start_export_xml);
    upstreamStatus = 'Unexpected state';
    await expect(runJob(QueueName.poll_export_xml)).rejects.toMatchObject({ status: 502 });
    upstreamStatus = 'READY';
    statusId = randomUUID();
    await expect(runJob(QueueName.poll_export_xml)).rejects.toMatchObject({ status: 502 });
    statusId = undefined;
    fileType = 'text/html';
    await expect(runJob(QueueName.poll_export_xml)).rejects.toMatchObject({ status: 502 });
    fileType = 'application/xml';
    disposition = 'attachment; filename="command.exe"';
    await runJob(QueueName.poll_export_xml);
    const verseauExportId = await getVerseauExportId(exportId);
    await getFile(exportId)
      .expect(200)
      .expect(
        'Content-Disposition',
        new RegExp(`^attachment; filename="?autosurveillance-${verseauExportId}\\.xml"?$`),
      );
  });
});
