/* eslint-disable @typescript-eslint/no-unused-vars, @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import * as dotenv from 'dotenv';
import { readFileSync } from 'node:fs';
import path from 'path';

dotenv.config({
  path: path.join(__dirname, '../test.envfile'),
  override: true,
});

// Set environment before importing modules
process.env.USE_SANDRE_MOCK = 'true';
process.env.OIDC_MOCK = 'true';
process.env.SFTP_PROVIDER = 'mock';
process.env.SANDRE_POLL_INTERVAL_SECONDS = '0';

import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import cookieParser from 'cookie-parser';
import type { PgBoss } from 'pg-boss';
import { queueProvider } from '@infra/queue/queue.provider';

import { DepotEntity } from '@dossier/depot/depot.entity';
import {
  AntivirusStatus,
  ControleName,
  ControleSandreStatus,
  ControleStatus,
  ControleType,
  DepotStatus,
  DepotStep,
  ErrorCode,
  EvenementType,
  MasaStatus,
} from '@lib/dossier';
import { MasaWebhookStatus } from '@dossier/masa/masa.model';
import { MasaService } from '@dossier/masa/masa.service';
import { QueueGateway, PGBOSS, QueueName, Queue, RapportDestinataire } from '@infra/queue/queue';
import { S3 } from '@infra/s3/s3';
import { S3_CLIENT } from '@infra/s3/s3.service';
import { AgentVerseauClient } from '@infra/agentVerseauClient/agentVerseauClient';
import { NotificationGateway } from '@notification/notification.gateway';
import { ROLE } from '@user/user.model';
import { SandreService } from '@dossier/controle/technique/sandre/sandre.service';
import { ApiModule } from '../../src/api/api.module';
import { Authentication } from '@authentication/authentication';
import { AuthenticationMiddleware } from '@authentication/authentication.middleware';
import { WorkerModule } from '@worker/worker.module';
import { FileProcessorService } from '@worker/fileProcessor/fileProcessor.service';
import { ControleMetierProcessorService } from '@worker/controleMetier/controleMetierProcessor.service';
import { ControleSandrePollProcessorService } from '@worker/controleSandre/controle-sandre-poll.processor.service';

import { startPostgresContainer, getPostgresConnectionUri } from '../testcontainer.config';
import {
  createReferentielDataset,
  seedCpy,
  seedPar,
  seedPmo,
  seedScl,
  seedSteu,
  seedSup,
  seedTlref,
  seedUrf,
} from '../createReferentielDataset';
import {
  seedUserWithDroits,
  clearUserWithDroits,
  seedVSteuSclItv,
  seedOrionRoleForPrincipal,
} from '../userWithDroitsDataset.helper';
import { waitForJobCompletion, waitFor, getJobsForDepot } from '../mock/queueTestHelper';

// Import shared mocks for infrastructure dependencies
import {
  S3TestMock,
  TransferClientTestMock,
  NotificationGatewayTestMock,
  AgenceEauClientTestMock,
} from '../mock/shared-mocks';
import { AgenceEauClient } from '@infra/agenceEauClient/agenceEauClient';
import { DepotError } from '@dossier/depot/depotError';
import { seedDepotFull } from '../depot.helper';
import { clearControles } from '../controle.helper';
import { LoggerService } from '@shared/logger/logger.service';
import { loggerValueMock } from '@shared/logger/logger.mock';
import { ControleEntity } from '@dossier/controle/controle.entity';
import { uploadTestDepot } from '../depotUpload.helper';
import { AntivirusGateway } from '@infra/antivirus/antivirus.gateway';
import { MockAntivirusGateway } from '@infra/antivirus/antivirus.mock';
import { AntivirusProcessorService } from '@worker/antivirus/antivirusProcessor.service';
import { AntivirusAnalysisEntity } from '@dossier/depot/antivirusAnalysis.entity';

/**
 * E2E Test Suite with Real PgBoss Queue and Worker Processing
 *
 * This test suite uses the real PgBoss queue implementation backed by
 * a testcontainer PostgreSQL database. It tests the full asynchronous
 * file processing flow including:
 * - File upload and S3 storage
 * - Job enqueuing to PgBoss
 * - Worker picking up and processing jobs
 * - Control executions (métier and Sandre)
 * - SFTP dispatch after successful controls
 */
describe('Dossier E2E - Real Queue Processing', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let authService: Authentication;
  let s3Mock: S3TestMock;
  let agentVerseauClientMock: TransferClientTestMock;
  let agenceEauClientMock: AgenceEauClientTestMock;
  let notificationMock: NotificationGatewayTestMock;
  let sandreService: SandreService;
  let testUserId: string;

  // Test user data matching AuthenticationMockService.getMockUser()
  // itvRfa (SIRET) is required to pass DroitsDepotService.validateDroits()
  const TEST_USER = {
    prCdn: 1000,
    sub: 'test-user-id',
    email: 'dev@example.com',
    nom: 'Test',
    prenom: 'User',
    agMail: 'contact-ag@example.com',
    agNom: 'Agent',
    agPrenom: 'Verseau',
    itvCdn: 100,
    itvRfa: '12345678901234', // SIRET for the intervenant
  };

  // STEU and SCL codes used in test XMLs - must match VSteuSclItv entries
  const TEST_STEU_CODE = 'TEST_STEU_001';
  const TEST_SCL_CODE = 'TEST_SCL_001';
  const SANDRE_FAILED_STEU_CODE = 'TEST_STEU_SANDRE_FAIL_001';
  const SANDRE_FAILED_SCL_CODE = 'TEST_SCL_SANDRE_FAIL_001';

  type ConfigurableSandreMock = SandreService & {
    defaultBehavior?: 'conformant' | 'non-conformant' | 'random';
    clearValidationResults?: () => void;
  };

  // Minimal valid XML with OuvrageDepollution and SystemeCollecte for rights validation
  const validXmlWithRights = `<?xml version="1.0" encoding="UTF-8"?>
<FctAssain xsi:schemaLocation="http://xml.sandre.eaufrance.fr/scenario/fct_assain/4 http://xml.sandre.eaufrance.fr/scenario/fct_assain/4/sandre_sc_fct_assain.xsd" xmlns="http://xml.sandre.eaufrance.fr/scenario/fct_assain/4" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <Scenario>
        <CodeScenario>FCT_ASSAIN</CodeScenario>
        <VersionScenario>4</VersionScenario>
        <NomScenario>Test Scenario</NomScenario>
        <DateCreationFichier>2025-01-01</DateCreationFichier>
        <DateDebutReference>2024-01-01</DateDebutReference>
        <DateFinReference>2024-12-31</DateFinReference>
        <Emetteur>
            <CdIntervenant schemeAgencyID="SIRET">12345678901234</CdIntervenant>
            <NomIntervenant>Test Emetteur</NomIntervenant>
            <Contact>
                <NomContact>Test Contact</NomContact>
                <MelContact>test@example.com</MelContact>
            </Contact>
        </Emetteur>
        <Destinataire>
            <CdIntervenant schemeAgencyID="SIRET">00000000000000</CdIntervenant>
            <NomIntervenant>Destinataire Test</NomIntervenant>
        </Destinataire>
    </Scenario>
    <OuvrageDepollution>
        <CdOuvrageDepollution>${TEST_STEU_CODE}</CdOuvrageDepollution>
        <TypeOuvrageDepollution>4</TypeOuvrageDepollution>
        <NomOuvrageDepollution>Ouvrage Test</NomOuvrageDepollution>
    </OuvrageDepollution>
    <SystemeCollecte>
        <CdSystemeCollecte>${TEST_SCL_CODE}</CdSystemeCollecte>
        <LbSystemeCollecte>Systeme Collecte Test</LbSystemeCollecte>
    </SystemeCollecte>
</FctAssain>`;

  const validXmlWithRightsAndMetierSuccess = validXmlWithRights
    .replaceAll(TEST_STEU_CODE, SANDRE_FAILED_STEU_CODE)
    .replaceAll(TEST_SCL_CODE, SANDRE_FAILED_SCL_CODE);

  const referentielSeedBase = 1000;

  const buildValidXmlWithCodes = (steuCode: string, sclCode: string): string => {
    return validXmlWithRights.replaceAll(TEST_STEU_CODE, steuCode).replaceAll(TEST_SCL_CODE, sclCode);
  };

  const uploadXmlDepot = async (xmlContent: string, filename: string): Promise<string> => {
    const response = await uploadTestDepot(app, s3Mock, xmlContent, filename);

    return (response.body as { id: string }).id;
  };

  const enqueueJob = async <TData extends object>(name: QueueName, data: TData): Promise<string | null> => {
    const queueService = app.get<Queue>(QueueGateway);
    return await queueService.send(name, data, { retryLimit: 0 });
  };

  const createTestDepotId = (prefix: string): string => {
    return `dep_${prefix}_${Date.now()}`;
  };

  const findDepotOrFail = async (depotId: string): Promise<DepotEntity> => {
    return await dataSource.getRepository(DepotEntity).findOneOrFail({
      where: { id: depotId },
    });
  };

  beforeAll(async () => {
    await startPostgresContainer({ new: true });
    const connectionUri = getPostgresConnectionUri();

    s3Mock = new S3TestMock();
    agentVerseauClientMock = new TransferClientTestMock();
    agenceEauClientMock = new AgenceEauClientTestMock();
    notificationMock = new NotificationGatewayTestMock();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ApiModule, WorkerModule],
    })
      .overrideProvider(PGBOSS)
      .useFactory({
        inject: queueProvider.inject,
        factory: (config: ConfigService, logger: LoggerService) =>
          queueProvider.useFactory(config, logger, { useListenNotify: true }),
      })
      .overrideProvider(AntivirusGateway)
      .useClass(MockAntivirusGateway)
      .overrideProvider(S3_CLIENT)
      .useValue({})
      .overrideProvider(S3)
      .useValue(s3Mock)
      .overrideProvider(AgentVerseauClient)
      .useValue(agentVerseauClientMock)
      .overrideProvider(AgenceEauClient)
      .useValue(agenceEauClientMock)
      .overrideProvider(NotificationGateway)
      .useValue(notificationMock)
      .overrideProvider(LoggerService)
      .useValue(loggerValueMock)
      .overrideProvider(ConfigService)
      .useValue(
        new ConfigService({
          ...process.env,
          DATABASE_URL: connectionUri,
          DDL_SYNC: 'true',
          QUEUE_PREFIX: '',
          MASA_API_KEY: 'private-token',
          // Exercise the injected scanner even when the local environment enables bypass.
          ANTIVIRUS_BYPASS: 'false',
        }),
      )
      .compile();

    const pgboss = moduleFixture.get<PgBoss>(PGBOSS);
    const work: PgBoss['work'] = pgboss.work.bind(pgboss);
    // NOTIFY wakes workers on commit. Keep a short fallback for retries and delayed jobs.
    jest
      .spyOn(pgboss, 'work')
      .mockImplementation((name, options, handler) =>
        work(name, { ...options, pollingIntervalSeconds: 0.5, notifyPollingIntervalSeconds: 0.5 }, handler),
      );

    app = moduleFixture.createNestApplication({ logger: false });
    app.use(cookieParser());

    const authMiddleware = app.get(AuthenticationMiddleware);
    app.use(authMiddleware.use.bind(authMiddleware));

    await app.init();

    dataSource = moduleFixture.get(DataSource);
    authService = moduleFixture.get(Authentication);
    sandreService = moduleFixture.get(SandreService);

    // Create referential data schemas and tables
    await createReferentielDataset(dataSource);
  }, 120000);

  beforeEach(async () => {
    // Reset mocks
    s3Mock.reset();
    agentVerseauClientMock.reset();
    agenceEauClientMock.reset();
    notificationMock.reset();
    (sandreService as ConfigurableSandreMock).defaultBehavior = 'conformant';
    (sandreService as ConfigurableSandreMock).clearValidationResults?.();

    await clearControles(dataSource);

    // Clear and reseed user data
    await clearUserWithDroits(dataSource);
    testUserId = await seedUserWithDroits(dataSource, TEST_USER);

    jest.spyOn(authService, 'validateToken').mockResolvedValue({
      cerbereId: TEST_USER.sub,
      mel: TEST_USER.email,
      itvCdn: TEST_USER.itvCdn,
      isExpertNational: false,
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('Full file processing flow with real queue', () => {
    it('does not publish process_file or download a Buffer while the streaming scan is pending', async () => {
      const scanner = app.get<AntivirusGateway>(AntivirusGateway);
      const originalScan: AntivirusGateway['scanStream'] = scanner.scanStream.bind(scanner);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const scanSpy = jest.spyOn(scanner, 'scanStream').mockImplementation(async (...args) => {
        await gate;
        return originalScan(...args);
      });
      const downloadSpy = jest.spyOn(s3Mock, 'download');
      let depotId!: string;
      try {
        depotId = await uploadXmlDepot(validXmlWithRights, 'stream-gate.xml');
        await waitFor(() => Promise.resolve(scanSpy.mock.calls.length > 0), { timeoutMs: 6000, pollIntervalMs: 50 });
        expect(downloadSpy).not.toHaveBeenCalled();
        expect(await getJobsForDepot(dataSource, QueueName.process_file, depotId)).toHaveLength(0);
        expect(await dataSource.getRepository(AntivirusAnalysisEntity).countBy({ depotId })).toBe(0);
      } finally {
        release();
        scanSpy.mockRestore();
        downloadSpy.mockRestore();
      }
      await waitForJobCompletion(dataSource, QueueName.process_file, depotId, { timeoutMs: 6000, pollIntervalMs: 100 });
      expect(await dataSource.getRepository(AntivirusAnalysisEntity).findOneBy({ depotId })).toMatchObject({
        status: 'clean',
      });
    }, 15000);

    it('persists a scan rejection and rejects without publishing a parser job or buffering the file', async () => {
      const scanner = app.get<AntivirusGateway>(AntivirusGateway);
      const scanSpy = jest.spyOn(scanner, 'scanStream').mockResolvedValue({
        verdict: 'rejected',
      });
      const downloadSpy = jest.spyOn(s3Mock, 'download');
      try {
        const depotId = await uploadXmlDepot(validXmlWithRights, 'infected.xml');
        await waitForJobCompletion(dataSource, QueueName.antivirus_scan, depotId, {
          timeoutMs: 6000,
          pollIntervalMs: 100,
        });
        expect(await findDepotOrFail(depotId)).toMatchObject({
          status: DepotStatus.REJETE,
          error: DepotError.ANTIVIRUS_REJECTED,
        });
        expect(await getJobsForDepot(dataSource, QueueName.process_file, depotId)).toHaveLength(0);
        expect(downloadSpy).not.toHaveBeenCalled();
      } finally {
        scanSpy.mockRestore();
        downloadSpy.mockRestore();
      }
    }, 12000);

    it.each([
      { failure: 'retryable verdict', expectedJobStatus: 'completed' },
      { failure: 'scanner exception', expectedJobStatus: 'failed' },
    ])(
      'exhausts three retries before rejecting a depot on $failure',
      async ({ failure, expectedJobStatus }) => {
        const depot = await dataSource.getRepository(DepotEntity).save({
          id: createTestDepotId('scan_exhaustion'),
          path: 'processing/scan-exhaustion.xml',
          nomOriginalFichier: 'scan.xml',
          tailleFichier: 7,
          type: 'application/xml',
          status: DepotStatus.EN_COURS_DE_TRAITEMENT,
          step: DepotStep.PENDING,
        });
        s3Mock.seed(depot.path, '<root/>');
        const scanner = app.get<AntivirusGateway>(AntivirusGateway);
        const scan = jest.spyOn(scanner, 'scanStream');
        if (failure === 'scanner exception') {
          scan.mockRejectedValue(new Error('Scanner unavailable'));
        } else {
          scan.mockResolvedValue({ verdict: 'error', retryable: true });
        }
        try {
          const job = {
            depotId: depot.id,
            filePath: depot.path,
            utilisateur: { id: testUserId, nom: 'N', prenom: 'P' },
          };
          await app.get<Queue>(QueueGateway).send(QueueName.antivirus_scan, job, {
            retryLimit: 3,
            retryDelay: 0,
            retryBackoff: false,
          });
          const result = await waitForJobCompletion(dataSource, QueueName.antivirus_scan, depot.id, {
            timeoutMs: 10000,
            pollIntervalMs: 100,
          });
          expect(result.status).toBe(expectedJobStatus);
          expect(scan).toHaveBeenCalledTimes(4);
          expect(await findDepotOrFail(depot.id)).toMatchObject({
            status: DepotStatus.REJETE,
            step: DepotStep.CONTROLE_FAILED,
            error: DepotError.ANTIVIRUS_RETRY_EXHAUSTED,
          });
          expect(
            await dataSource.getRepository(AntivirusAnalysisEntity).findOneBy({ depotId: depot.id }),
          ).toMatchObject({
            status: AntivirusStatus.ERROR,
            retryable: true,
          });
          expect(await getJobsForDepot(dataSource, QueueName.process_file, depot.id)).toHaveLength(0);
        } finally {
          scan.mockRestore();
        }
      },
      15000,
    );

    it('rolls back both the clean verdict and real SQL publication when a scan handoff fails', async () => {
      const depot = await dataSource.getRepository(DepotEntity).save({
        id: createTestDepotId('scan_handoff'),
        path: 'processing/atomic-scan.xml',
        nomOriginalFichier: 'scan.xml',
        tailleFichier: 7,
        type: 'application/xml',
        status: DepotStatus.EN_COURS_DE_TRAITEMENT,
        step: DepotStep.PENDING,
      });
      s3Mock.seed(depot.path, '<root/>');
      const queue = app.get<Queue>(QueueGateway);
      const send: Queue['send'] = queue.send.bind(queue);
      const spy = jest.spyOn(queue, 'send').mockImplementation(async (name, data, options) => {
        const id = await send(name, data, options);
        if (name === String(QueueName.process_file)) {
          throw new Error('Failure after SQL insertion');
        }
        return id;
      });
      const processor = app.get(AntivirusProcessorService);
      const job = { depotId: depot.id, filePath: depot.path, utilisateur: { id: testUserId, nom: 'N', prenom: 'P' } };
      try {
        await expect(processor.process({ ...job, isFinalAttempt: false })).rejects.toThrow('ANTIVIRUS_RETRY');
        expect(await getJobsForDepot(dataSource, QueueName.process_file, depot.id)).toHaveLength(0);
        expect(await dataSource.getRepository(AntivirusAnalysisEntity).countBy({ depotId: depot.id })).toBe(0);
      } finally {
        spy.mockRestore();
      }
      const scanner = app.get<AntivirusGateway>(AntivirusGateway);
      const scanSpy = jest.spyOn(scanner, 'scanStream').mockResolvedValueOnce({ verdict: 'error', retryable: true });
      try {
        await queue.send(QueueName.antivirus_scan, job, { retryLimit: 1, retryDelay: 0, retryBackoff: false });
        await waitForJobCompletion(dataSource, QueueName.antivirus_scan, depot.id, {
          timeoutMs: 6000,
          pollIntervalMs: 100,
        });
        expect(scanSpy).toHaveBeenCalledTimes(2);
        expect(await getJobsForDepot(dataSource, QueueName.process_file, depot.id)).toHaveLength(1);
      } finally {
        scanSpy.mockRestore();
      }
      await waitForJobCompletion(dataSource, QueueName.process_file, depot.id, {
        timeoutMs: 6000,
        pollIntervalMs: 100,
      });
    }, 15000);

    it.each([
      { format: 'spaces and LF', fixture: 'spaces-lf.xml', indent: '    ', lineEnding: '\n', seedId: 1100 },
      { format: 'spaces and CRLF', fixture: 'spaces-crlf.xml', indent: '    ', lineEnding: '\r\n', seedId: 1101 },
      { format: 'tabs and LF', fixture: 'tabs-lf.xml', indent: '\t', lineEnding: '\n', seedId: 1102 },
      { format: 'tabs and CRLF', fixture: 'tabs-crlf.xml', indent: '\t', lineEnding: '\r\n', seedId: 1103 },
    ])(
      'should add AG NomContact and MelContact to the dispatched XML while preserving $format',
      async ({ fixture, indent, lineEnding, seedId }) => {
        const steuCode = `TEST_STEU_CONTACT_${seedId}`;
        const sclCode = `TEST_SCL_CONTACT_${seedId}`;
        await seedVSteuSclItv(dataSource, steuCode, sclCode, TEST_USER.itvRfa);
        await seedSteu(dataSource, seedId, steuCode, { steuEncoursAn: 2024 });
        await seedScl(dataSource, seedId, sclCode);
        await seedTlref(dataSource, seedId, 'LREF_01', '4', 'Type ouvrage test');

        // Start without contact tags so the test proves they were added, not just retained.
        const xmlContent = buildValidXmlWithCodes(steuCode, sclCode)
          .replace(/ {12}<Contact>[\s\S]*?<\/Contact>\n/, '')
          .replace(/^( +)/gm, (spaces) => indent.repeat(spaces.length / 4))
          .replaceAll('\n', lineEnding)
          .concat(lineEnding);
        expect(xmlContent).not.toContain('<NomContact>');
        expect(xmlContent).not.toContain('<MelContact>');

        const filename = `contact-${seedId}.xml`;
        const depotId = await uploadXmlDepot(xmlContent, filename);
        const sftpResult = await waitForJobCompletion(dataSource, QueueName.send_to_sftp, depotId, {
          timeoutMs: 10000,
          pollIntervalMs: 200,
        });
        expect(sftpResult.status).toBe('completed');
        expect((await findDepotOrFail(depotId)).step).toBe(DepotStep.SFTP_COMPLETED);
        const pollJobs = await getJobsForDepot(dataSource, QueueName.controle_sandre_poll, depotId);
        expect(pollJobs[0].data).toMatchObject({
          sessionId: expect.stringMatching(/^session_mock_token_/),
          taskId: expect.stringMatching(/^mock_token_/),
        });
        expect(pollJobs[0].data).not.toHaveProperty('jeton');

        const sentFile = agentVerseauClientMock.calls.find((call) => call.fileName === `${depotId}_${filename}`);
        expect(sentFile).toBeDefined();
        const expectedXml = readFileSync(path.join(__dirname, '../fixtures/xml/depot-contact', fixture), 'utf-8');

        // Compare raw XML, not parsed nodes: every original whitespace character must survive.
        expect(sentFile?.file.toString('utf-8')).toBe(expectedXml);
      },
      15000,
    );

    it.each(['contact-ag@example.com', null])(
      'overwrites the dispatched contact with AG values even when the AG email is %j',
      async (agMail) => {
        await clearUserWithDroits(dataSource);
        testUserId = await seedUserWithDroits(dataSource, { ...TEST_USER, agMail });
        const seedId = agMail === null ? 1105 : 1104;
        const steuCode = `TEST_STEU_CONTACT_${seedId}`;
        const sclCode = `TEST_SCL_CONTACT_${seedId}`;
        await seedVSteuSclItv(dataSource, steuCode, sclCode, TEST_USER.itvRfa);
        await seedSteu(dataSource, seedId, steuCode, { steuEncoursAn: 2024 });
        await seedScl(dataSource, seedId, sclCode);
        await seedTlref(dataSource, seedId, 'LREF_01', '4', 'Type ouvrage test');

        const xmlContent = buildValidXmlWithCodes(steuCode, sclCode);
        const filename = `contact-${seedId}.xml`;
        const depotId = await uploadXmlDepot(xmlContent, filename);
        const result = await waitForJobCompletion(dataSource, QueueName.send_to_sftp, depotId, {
          timeoutMs: 10000,
          pollIntervalMs: 200,
        });

        expect(result.status).toBe('completed');
        const sentFile = agentVerseauClientMock.calls.find((call) => call.fileName === `${depotId}_${filename}`);
        expect(sentFile?.file.toString('utf-8')).toBe(
          xmlContent
            .replace('<NomContact>Test Contact</NomContact>', '<NomContact>AGENT Verseau</NomContact>')
            .replace('<MelContact>test@example.com</MelContact>', `<MelContact>${agMail ?? ''}</MelContact>`),
        );
        expect((await findDepotOrFail(depotId)).step).toBe(DepotStep.SFTP_COMPLETED);
      },
      15000,
    );

    it('rolls back the job and confirmation together, then accepts concurrent retries once', async () => {
      const initialized = await request(app.getHttpServer())
        .post('/depot/upload/init')
        .set('Cookie', ['access_token=test-token'])
        .send({
          fileName: 'enqueue-error.xml',
          size: Buffer.byteLength(validXmlWithRights),
          contentType: 'application/xml',
        })
        .expect(201);
      const { depotId, uploadUrl } = initialized.body as { depotId: string; uploadUrl: string };
      s3Mock.seed(decodeURIComponent(new URL(uploadUrl).pathname.slice(1)), validXmlWithRights);
      const queueService = app.get<Queue>(QueueGateway);
      const originalSend = queueService.send.bind(queueService);
      const queueSpy = jest.spyOn(queueService, 'send').mockImplementation(async (name: string, data, options) => {
        const result = await originalSend(name, data, options);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
        if (name === QueueName.antivirus_scan) {
          throw new Error('Failure after SQL insertion, before transaction commit');
        }
        return result as string | null;
      });

      try {
        await request(app.getHttpServer())
          .post(`/depot/${depotId}/upload/complete`)
          .set('Cookie', ['access_token=test-token'])
          .expect(500);
        const finalDepot = await findDepotOrFail(depotId);
        expect(finalDepot.path).toBeNull();
        expect(finalDepot.step).toBe(DepotStep.UPLOADING_TO_S3);
        expect(notificationMock.sendEmail).not.toHaveBeenCalled();
        const processFileJobs = await getJobsForDepot(dataSource, QueueName.antivirus_scan, depotId);
        expect(processFileJobs).toHaveLength(0);
      } finally {
        queueSpy.mockRestore();
      }
      await Promise.all(
        [1, 2].map(() =>
          request(app.getHttpServer())
            .post(`/depot/${depotId}/upload/complete`)
            .set('Cookie', ['access_token=test-token'])
            .expect(201),
        ),
      );
      expect(await getJobsForDepot(dataSource, QueueName.antivirus_scan, depotId)).toHaveLength(1);
    }, 12000);

    it('should process file and verify control jobs are not dispatched because user lacks rights', async () => {
      // Valid XML content
      const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<Scenario xmlns="http://www.sandre.eaufrance.fr/2A/2024.1">
  <Emetteur>
    <Contact>
      <NomContact>Control Test</NomContact>
    </Contact>
  </Emetteur>
</Scenario>`;

      const response = await uploadTestDepot(app, s3Mock, xmlContent, 'control-dispatch-test.xml');

      const depotId = (response.body as { id: string }).id;

      // Wait for process_file to complete
      await waitForJobCompletion(dataSource, QueueName.process_file, depotId, {
        timeoutMs: 6000,
        pollIntervalMs: 200,
      });

      const metierJobs = await getJobsForDepot(dataSource, QueueName.controle_metier, depotId);
      const sandreJobs = await getJobsForDepot(dataSource, QueueName.controle_sandre_upload, depotId);
      expect(metierJobs.length).toBe(0);
      expect(sandreJobs.length).toBe(0);

      // Check that controls were processed
      const finalDepot = await dataSource.getRepository(DepotEntity).findOneOrFail({
        where: { id: depotId },
      });
      expect(finalDepot.error).toEqual(DepotError.DROITS_INSUFFISANTS);
    }, 12000);

    it('should process file and dispatch the business control job', async () => {
      // Seed VSteuSclItv to authorize the user's SIRET for the STEU and SCL codes in the XML
      await seedVSteuSclItv(dataSource, TEST_STEU_CODE, TEST_SCL_CODE, TEST_USER.itvRfa);

      const response = await uploadTestDepot(app, s3Mock, validXmlWithRights, 'control-dispatch-test.xml');

      const depotId = (response.body as { id: string }).id;

      // Wait for process_file to complete
      await waitForJobCompletion(dataSource, QueueName.process_file, depotId, {
        timeoutMs: 6000,
        pollIntervalMs: 200,
      });

      // Sequential flow: FileProcessor dispatches only the business control job
      const metierJobs = await getJobsForDepot(dataSource, QueueName.controle_metier, depotId);
      expect(metierJobs.length).toBe(1);
      const sandreUploadJobs = await getJobsForDepot(dataSource, QueueName.controle_sandre_upload, depotId);
      expect(sandreUploadJobs.length).toBe(0);

      // Wait for the business control job to complete
      const metierResult = await waitForJobCompletion(dataSource, QueueName.controle_metier, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });
      expect(metierResult.status).toBe('completed');

      // Referential data is not seeded, so V1 controls fail (business failure):
      // the depot is rejected, the deposant receives a rapport, and the SANDRE
      // control is never dispatched.
      const diffusionRapportResult = await waitForJobCompletion(dataSource, QueueName.diffusion_rapport, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });
      expect(diffusionRapportResult.status).toBe('completed');
      expect(diffusionRapportResult.job?.data).toMatchObject({
        depotId,
        destinataires: [RapportDestinataire.DEPOSANT],
      });

      // Report diffusion advances the current step; inspect the rejection in history
      // only after the entire business-failure flow has completed.
      const finalDepot = await findDepotOrFail(depotId);
      expect(finalDepot.status).toBe(DepotStatus.REJETE);
      expect(finalDepot.step).toBe(DepotStep.SEND_EMAIL_TO_DEPOSANT);
      expect(finalDepot.stepHistory).toContain(DepotStep.CONTROLE_FAILED);
      expect(finalDepot.controleStatus).toBe(ControleStatus.FAILED);
      expect(finalDepot.controleSandreStatus).toBe(ControleSandreStatus.PENDING);
      expect(finalDepot.error).not.toEqual(DepotError.DROITS_INSUFFISANTS);
      expect(finalDepot.rapportPath).toBe(`depots/${depotId}/report.pdf`);

      // SANDRE control is never dispatched after a business failure
      const sandreJobs = await getJobsForDepot(dataSource, QueueName.controle_sandre_upload, depotId);
      expect(sandreJobs.length).toBe(0);

      const controles = await dataSource.getRepository(ControleEntity).find({
        where: { depotId: depotId },
      });

      // Controles should have been created (dispatched and processed)
      expect(controles.length).toBeGreaterThan(0);

      // Some V1 controles should fail because referentiel data is not seeded
      // (e.g. CTL002 for STEU, CTL022 for SCL, CTL024 for type ouvrage)
      const failedControles = controles.filter((c) => c.success === false);
      expect(failedControles.length).toBeGreaterThan(0);

      // No technical error should occur since the system processes controles correctly
      const technicalErrors = controles.filter((c) => c.error === ErrorCode.E2_999);
      expect(technicalErrors.length).toBe(0);
    }, 15000);

    describe('Business controls for an uploaded XML with two stations', () => {
      const smallerSteu = 'TEST_STEU_CAPACITY_SMALL';
      const largerSteu = 'TEST_STEU_CAPACITY_LARGE';
      const scl = 'TEST_SCL_CAPACITY';
      const sampleDate = '2024-06-15';

      beforeAll(async () => {
        await seedScl(dataSource, 1200, scl);
        await seedTlref(dataSource, 1200, 'LREF_01', '4');
        await seedTlref(dataSource, 1201, 'LREF_16', 'A3');
        await seedTlref(dataSource, 1202, 'LREF_16', 'A4');
        await seedTlref(dataSource, 1203, 'LREF_20', 'A');
        await seedTlref(dataSource, 1204, 'LREF_18', '4');
        await seedSup(dataSource, '3');
        await seedPar(dataSource, '1552');
        await seedPar(dataSource, '1313');
        await seedUrf(dataSource, '120');
        await seedUrf(dataSource, '162');

        const stations = [
          { id: 1200, code: smallerSteu, capacity: 3000, previousCapacity: 4000 },
          { id: 1201, code: largerSteu, capacity: 4000, previousCapacity: 3000 },
        ];
        for (const { id, code, capacity, previousCapacity } of stations) {
          await seedSteu(dataSource, id, code, { steuEncoursAn: 2024 });
          await seedPmo(dataSource, id * 10 + 3, id, '1', 1201);
          await seedPmo(dataSource, id * 10 + 4, id, '2', 1202);
          await seedCpy(dataSource, id * 10 + 3, id, 2023, previousCapacity);
          await seedCpy(dataSource, id * 10 + 4, id, 2024, capacity);
        }
      });

      function stationXml(code: string, analysisStatus: string): string {
        const points = [
          { number: '1', location: 'A3', volume: 4000 },
          { number: '2', location: 'A4', volume: 3500 },
        ];
        return `<OuvrageDepollution>
          <CdOuvrageDepollution>${code}</CdOuvrageDepollution>
          <TypeOuvrageDepollution>4</TypeOuvrageDepollution>
          ${points
            .map(
              ({ number, location, volume }) => `<PointMesure>
                <NumeroPointMesure>${number}</NumeroPointMesure>
                <LocGlobalePointMesure>${location}</LocGlobalePointMesure>
                <Prlvt>
                  <DatePrlvt>${sampleDate}</DatePrlvt>
                  <Support><CdSupport>3</CdSupport></Support>
                  <Analyse>
                    <RsAnalyse>${volume}</RsAnalyse>
                    <StatutRsAnalyse>${analysisStatus}</StatutRsAnalyse>
                    <QualRsAnalyse>4</QualRsAnalyse>
                    <Parametre><CdParametre>1552</CdParametre></Parametre>
                    <UniteMesure><CdUniteMesure>120</CdUniteMesure></UniteMesure>
                  </Analyse>
                  <Analyse>
                    <RsAnalyse>200</RsAnalyse>
                    <StatutRsAnalyse>A</StatutRsAnalyse>
                    <QualRsAnalyse>4</QualRsAnalyse>
                    <Parametre><CdParametre>1313</CdParametre></Parametre>
                    <UniteMesure><CdUniteMesure>162</CdUniteMesure></UniteMesure>
                  </Analyse>
                </Prlvt>
              </PointMesure>`,
            )
            .join('')}
        </OuvrageDepollution>`;
      }

      it.each([
        { status: 'A', rejected: false, outcome: 'sends the depot to SANDRE despite the V2 warnings' },
        { status: '4', rejected: true, outcome: 'rejects the depot and retains both occurrences of the V1 error' },
      ])(
        '$outcome',
        async ({ status, rejected }) => {
          await seedVSteuSclItv(dataSource, smallerSteu, scl, TEST_USER.itvRfa);
          await seedVSteuSclItv(dataSource, largerSteu, '', TEST_USER.itvRfa);
          if (rejected) {
            // A non-standard analysis status makes this a flux qualifié, which requires an expert bassin.
            await seedOrionRoleForPrincipal(dataSource, TEST_USER.prCdn, ROLE.EXPERT_BASSIN_VERSEAU);
          }

          // Both stations have the same measurements. Only the smaller one exceeds the volume threshold.
          // Code "4" exists as a qualification (LREF_18), but not as a status (LREF_20).
          const xml = validXmlWithRights
            .replace(
              /<OuvrageDepollution>[\s\S]*?<\/OuvrageDepollution>/,
              `${stationXml(smallerSteu, 'A')}\n${stationXml(largerSteu, status)}`,
            )
            .replace(TEST_SCL_CODE, scl);
          const depotId = await uploadXmlDepot(xml, `business-controls-status-${status}.xml`);

          const processJob = await waitForJobCompletion(dataSource, QueueName.process_file, depotId, {
            timeoutMs: 6000,
            pollIntervalMs: 200,
          });
          expect(processJob.status).toBe('completed');
          await expect(findDepotOrFail(depotId)).resolves.toMatchObject({ error: null });

          const controlJob = await waitForJobCompletion(dataSource, QueueName.controle_metier, depotId, {
            timeoutMs: 10000,
            pollIntervalMs: 200,
          });
          expect(controlJob.status).toBe('completed');

          const controles = await dataSource.getRepository(ControleEntity).findBy({ depotId });
          const statuses = controles.filter(({ name }) => name === ControleName.CTL008);
          const statusError = {
            type: ControleType.CONTROLE_V1,
            success: false,
            error: ErrorCode.E2_008,
            errorParams: ['4'],
            evenementType: EvenementType.ERREUR,
          };
          expect(statuses).toMatchObject(
            rejected ? [statusError, statusError] : [{ type: ControleType.CONTROLE_V1, success: true }],
          );
          expect(controles.filter(({ evenementType }) => evenementType === EvenementType.ERREUR)).toEqual(
            rejected ? statuses : [],
          );
          expect(controles.filter(({ name }) => name === ControleName.CTL051)).toMatchObject([
            {
              type: ControleType.CONTROLE_V2,
              success: false,
              error: ErrorCode.E2_051,
              errorParams: [smallerSteu, sampleDate, '3600.00', '4000', '≥', '3500', '<'],
              evenementType: EvenementType.AVERTISSEMENT,
            },
          ]);
          const pollutionWarnings = controles.filter(({ name }) => name === ControleName.CTL060);
          expect(pollutionWarnings).toHaveLength(2);
          for (const [code, capacity, threshold] of [
            [smallerSteu, '3000', '4500.00'],
            [largerSteu, '4000', '6000.00'],
          ]) {
            expect(pollutionWarnings.find(({ errorParams }) => errorParams?.[0] === code)).toMatchObject({
              type: ControleType.CONTROLE_V2,
              success: false,
              error: ErrorCode.E2_060,
              errorParams: [code, '13333.33', capacity, threshold, sampleDate],
              evenementType: EvenementType.AVERTISSEMENT,
            });
          }

          const followUpQueue = rejected ? QueueName.diffusion_rapport : QueueName.send_to_sftp;
          const followUp = await waitForJobCompletion(dataSource, followUpQueue, depotId, {
            timeoutMs: 10000,
            pollIntervalMs: 200,
          });
          expect(followUp.status).toBe('completed');
          await expect(findDepotOrFail(depotId)).resolves.toMatchObject({
            controleStatus: rejected ? ControleStatus.FAILED : ControleStatus.SUCCESS,
          });
          const sandreJobs = await getJobsForDepot(dataSource, QueueName.controle_sandre_upload, depotId);
          expect(sandreJobs).toHaveLength(rejected ? 0 : 1);
        },
        15000,
      );
    });

    it('should generate and send rapport when controle v1 and v2 pass but sandre fails', async () => {
      await seedVSteuSclItv(dataSource, SANDRE_FAILED_STEU_CODE, SANDRE_FAILED_SCL_CODE, TEST_USER.itvRfa);
      await seedSteu(dataSource, 101, SANDRE_FAILED_STEU_CODE, { steuEncoursAn: 2024 });
      await seedScl(dataSource, 101, SANDRE_FAILED_SCL_CODE, 'Systeme Collecte Test');
      await seedTlref(dataSource, 101, 'LREF_01', '4', 'Type ouvrage test');

      (sandreService as ConfigurableSandreMock).defaultBehavior = 'non-conformant';

      const response = await uploadTestDepot(
        app,
        s3Mock,
        validXmlWithRightsAndMetierSuccess,
        'sandre-failed-rapport.xml',
      );

      const depotId = (response.body as { id: string }).id;

      await waitForJobCompletion(dataSource, QueueName.process_file, depotId, {
        timeoutMs: 6000,
        pollIntervalMs: 200,
      });

      // Sequential flow: business control completes first, then dispatches the SANDRE control
      const metierResult = await waitForJobCompletion(dataSource, QueueName.controle_metier, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });
      expect(metierResult.status).toBe('completed');

      const sandreUploadResult = await waitForJobCompletion(dataSource, QueueName.controle_sandre_upload, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });
      expect(sandreUploadResult.status).toBe('completed');

      const sandrePollResult = await waitForJobCompletion(dataSource, QueueName.controle_sandre_poll, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });
      expect(sandrePollResult.status).toBe('completed');

      const diffusionRapportResult = await waitForJobCompletion(dataSource, QueueName.diffusion_rapport, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });

      expect(diffusionRapportResult.status).toBe('completed');

      const sftpJobs = await getJobsForDepot(dataSource, QueueName.send_to_sftp, depotId);
      expect(sftpJobs).toHaveLength(0);

      const controles = await dataSource.getRepository(ControleEntity).find({
        where: { depotId },
      });

      expect(controles.length).toBeGreaterThan(0);
      expect(
        controles
          .filter((controle) => !controle.success)
          .map((controle) => [controle.name, controle.error, controle.evenementType]),
      ).toEqual([]);

      const finalDepot = await dataSource.getRepository(DepotEntity).findOneOrFail({
        where: { id: depotId },
      });

      expect(finalDepot.status).toBe(DepotStatus.REJETE);
      expect(finalDepot.step).toBe(DepotStep.SEND_EMAIL_TO_DEPOSANT);
      expect(finalDepot.controleStatus).toBe(ControleStatus.SUCCESS);
      expect(finalDepot.controleSandreStatus).toBe(ControleSandreStatus.FAILED);
      expect(finalDepot.error).not.toEqual(DepotError.DROITS_INSUFFISANTS);
      expect(finalDepot.rapportPath).toBe(`depots/${depotId}/report.pdf`);

      expect(controles.every((controle) => controle.success)).toBe(true);

      const pdfUpload = s3Mock.uploads.find((upload) => upload.key === finalDepot.rapportPath);
      expect(pdfUpload).toBeDefined();
      expect(pdfUpload?.contentType).toBe('application/pdf');
      expect(finalDepot.rapportPath ? s3Mock.hasFile(finalDepot.rapportPath) : false).toBe(true);

      expect(notificationMock.sendEmail).toHaveBeenCalledTimes(1);
      expect(notificationMock.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Rapport de rejet du dépôt',
          depotId,
          nomOriginalFichier: 'sandre-failed-rapport.xml',
          prenom: TEST_USER.prenom,
          nom: TEST_USER.nom,
          to: [{ email: TEST_USER.email, name: `${TEST_USER.prenom} ${TEST_USER.nom}` }],
          attachments: [
            expect.objectContaining({
              fileName: `rapport-${depotId}.pdf`,
            }),
          ],
        }),
        2,
      );
    }, 15000);

    it('should generate and send rapport when MASA refuses a depot after successful controls', async () => {
      const depotId = createTestDepotId('masa_refuse');
      const depotPath = `${depotId}_masa-refuse.xml`;

      await seedDepotFull(dataSource, {
        id: depotId,
        nomOriginalFichier: 'masa-refuse.xml',
        tailleFichier: validXmlWithRights.length,
        type: 'application/xml',
        path: depotPath,
        status: DepotStatus.EN_COURS_DE_TRAITEMENT,
        step: DepotStep.SFTP_COMPLETED,
        userId: testUserId,
      });
      s3Mock.seed(depotPath, validXmlWithRights);

      const masaService = app.get(MasaService);
      await masaService.processRetourAgentVerseau({
        verseau2DepotId: depotId,
        numeroDepotVerseau1: 'V1-REFUSE-123',
        statut: MasaWebhookStatus.REJETE,
        rapport: 'Depot refuse par MASA',
      });

      const processAfterMasaResult = await waitForJobCompletion(
        dataSource,
        QueueName.process_after_masa_webhook,
        depotId,
        {
          timeoutMs: 10000,
          pollIntervalMs: 200,
        },
      );
      expect(processAfterMasaResult.status).toBe('completed');

      const diffusionRapportResult = await waitForJobCompletion(dataSource, QueueName.diffusion_rapport, depotId, {
        timeoutMs: 10000,
        pollIntervalMs: 200,
      });
      expect(diffusionRapportResult.status).toBe('completed');
      expect(diffusionRapportResult.job?.data).toMatchObject({
        depotId,
        destinataires: [RapportDestinataire.DEPOSANT],
      });
      expect(agenceEauClientMock.getClient('11111111111111').send).not.toHaveBeenCalled();

      const finalDepot = await findDepotOrFail(depotId);
      expect(finalDepot.status).toBe(DepotStatus.REJETE);
      expect(finalDepot.step).toBe(DepotStep.SEND_EMAIL_TO_DEPOSANT);
      expect(finalDepot.rapportPath).toBe(`depots/${depotId}/report.pdf`);

      const pdfUpload = s3Mock.uploads.find((upload) => upload.key === finalDepot.rapportPath);
      expect(pdfUpload).toBeDefined();
      expect(pdfUpload?.contentType).toBe('application/pdf');
      expect(finalDepot.rapportPath ? s3Mock.hasFile(finalDepot.rapportPath) : false).toBe(true);

      expect(notificationMock.sendEmail).toHaveBeenCalledTimes(1);
      expect(notificationMock.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Rapport du dépôt V1-REFUSE-123',
          depotId,
          nomOriginalFichier: 'masa-refuse.xml',
          statut: MasaStatus.REFUSE,
          numeroDepotVerseau1: 'V1-REFUSE-123',
          prenom: TEST_USER.prenom,
          nom: TEST_USER.nom,
          to: [{ email: TEST_USER.email, name: `${TEST_USER.prenom} ${TEST_USER.nom}` }],
          attachments: [
            expect.objectContaining({
              fileName: `rapport-${depotId}.pdf`,
            }),
          ],
        }),
        2,
      );
    }, 20000);

    it('should not enqueue diffusion_rapport when fileProcessor has a technical error', async () => {
      const fileProcessorService = app.get(FileProcessorService);
      const spy = jest
        .spyOn(fileProcessorService, 'process')
        .mockRejectedValue(new Error('Technical error in fileProcessor'));

      const depotId = createTestDepotId('process_file_error');
      const jobId = await enqueueJob(QueueName.process_file, {
        depotId,
        filePath: 'tech-error.xml',
        utilisateur: { id: testUserId, nom: TEST_USER.nom, prenom: TEST_USER.prenom },
      });

      const processFileResult = await waitForJobCompletion(dataSource, QueueName.process_file, depotId, {
        timeoutMs: 6000,
        pollIntervalMs: 200,
      });

      expect(jobId).toBeTruthy();
      expect(processFileResult.status).toBe('failed');
      const diffusionRapportJobs = await getJobsForDepot(dataSource, QueueName.diffusion_rapport, depotId);
      expect(diffusionRapportJobs).toHaveLength(0);
      spy.mockRestore();
    }, 15000);

    it('should not enqueue diffusion_rapport when controleMetier has a technical error', async () => {
      const controleMetierService = app.get(ControleMetierProcessorService);
      const spy = jest
        .spyOn(controleMetierService, 'process')
        .mockRejectedValue(new Error('Technical error in controleMetier'));

      const depotId = createTestDepotId('controle_metier_error');
      const jobId = await enqueueJob(QueueName.controle_metier, {
        depotId,
        filePath: 'tech-error-metier.xml',
      });

      const controleMetierResult = await waitForJobCompletion(dataSource, QueueName.controle_metier, depotId, {
        timeoutMs: 6000,
        pollIntervalMs: 200,
      });

      expect(jobId).toBeTruthy();
      expect(controleMetierResult.status).toBe('failed');
      const diffusionRapportJobs = await getJobsForDepot(dataSource, QueueName.diffusion_rapport, depotId);
      expect(diffusionRapportJobs).toHaveLength(0);
      spy.mockRestore();
    }, 15000);

    it('should not enqueue diffusion_rapport when sandre polling has a technical error', async () => {
      const sandrePollService = app.get(ControleSandrePollProcessorService);
      const spy = jest
        .spyOn(sandrePollService, 'process')
        .mockRejectedValue(new Error('Technical error in sandrePoll'));

      const depotId = createTestDepotId('sandre_poll_error');
      const jobId = await enqueueJob(QueueName.controle_sandre_poll, {
        depotId,
        jeton: 'mock-jeton',
        attemptCount: 0,
      });

      const sandrePollResult = await waitForJobCompletion(dataSource, QueueName.controle_sandre_poll, depotId, {
        timeoutMs: 6000,
        pollIntervalMs: 200,
      });

      expect(jobId).toBeTruthy();
      expect(sandrePollResult.status).toBe('failed');
      const diffusionRapportJobs = await getJobsForDepot(dataSource, QueueName.diffusion_rapport, depotId);
      expect(diffusionRapportJobs).toHaveLength(0);
      spy.mockRestore();
    }, 15000);
  });
});
