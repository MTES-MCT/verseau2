import * as dotenv from 'dotenv';
import path from 'path';

dotenv.config({
  path: path.join(__dirname, '../test.envfile'),
  override: true,
});

import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ConfigServiceTestMock } from '../mock/shared-mocks';
import request from 'supertest';
import type { App } from 'supertest/types';
import cookieParser from 'cookie-parser';
import { ApiModule } from '../../src/api/api.module';
import { PGBOSS } from '../../src/infra/queue/queue';
import { InfraModule } from '@infra/infra.module';
import { InfraWithRealDbMockModule } from '../mock/infraWithRealDbMock.module';
import { initTestContainerImports } from '../init/initTestContainer';
import { getPostgresConnectionUri, startPostgresContainer } from '../testcontainer.config';
import { Authentication } from '@authentication/authentication';
import { LoggerService } from '@shared/logger/logger.service';
import { loggerValueMock } from '@shared/logger/logger.mock';
import { ThrottlerConfigModule } from '@infra/throttler/throttler.module';
import { MasaProvider } from '@masa/masa.provider';
import { FIRST_TRANSMISSION_YEAR } from '@lib/dossier';
import { bilanCases } from './bilan.cases';
import { evenementCases } from './evenement.cases';

export type SuiviMasaMock = jest.Mocked<
  Pick<
    MasaProvider,
    | 'findIntervenantById'
    | 'findVSteuSclItvByItvRfa'
    | 'findSteuBatchBySandreCdas'
    | 'findSclBatchBySandreCdas'
    | 'findBilanSteu'
    | 'findBilanScl'
    | 'findSteuDetail'
    | 'findSclDetail'
    | 'findEvenementSteu'
    | 'findEvenementScl'
    | 'findTransmissionASRetardSteu'
    | 'findTransmissionASRetardScl'
  >
>;

const mockMasaProvider: SuiviMasaMock = {
  findIntervenantById: jest.fn(),
  findVSteuSclItvByItvRfa: jest.fn(),
  findSteuBatchBySandreCdas: jest.fn(),
  findSclBatchBySandreCdas: jest.fn(),
  findBilanSteu: jest.fn(),
  findBilanScl: jest.fn(),
  findSteuDetail: jest.fn(),
  findSclDetail: jest.fn(),
  findEvenementSteu: jest.fn(),
  findEvenementScl: jest.fn(),
  findTransmissionASRetardSteu: jest.fn(),
  findTransmissionASRetardScl: jest.fn(),
};

// All three controllers use the same read-only API fixture.
let app: INestApplication<App>;
const getServer = () => app.getHttpServer();

beforeAll(async () => {
  await startPostgresContainer();
  const connectionUri = getPostgresConnectionUri();

  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [...initTestContainerImports(connectionUri), ApiModule, ThrottlerConfigModule],
  })
    .overrideModule(InfraModule)
    .useModule(InfraWithRealDbMockModule)
    .overrideProvider(PGBOSS)
    .useValue(null)
    .overrideProvider(LoggerService)
    .useValue(loggerValueMock)
    .overrideProvider(ConfigService)
    .useValue(new ConfigServiceTestMock())
    .overrideProvider(MasaProvider)
    .useValue(mockMasaProvider)
    .compile();

  app = moduleFixture.createNestApplication({ logger: false });
  app.use(cookieParser());
  await app.init();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  jest.spyOn(app.get(Authentication), 'validateToken').mockResolvedValue({
    cerbereId: 'test-sub',
    mel: 'test@example.com',
    itvCdn: 200,
    isExpertNational: false,
  });
  mockMasaProvider.findIntervenantById.mockResolvedValue({ intervenantId: 1, intervenantSiret: 'SIRET_TEST' });
  mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
    ouvrageDepollutionCodes: ['STEU_TEST_001'],
    systemeCollecteCodes: ['SCL_TEST_001'],
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const mock of Object.values(mockMasaProvider)) {
    mock.mockReset();
  }
});

describe('BilanController (e2e)', () => bilanCases(getServer, mockMasaProvider));
describe('EvenementController (e2e)', () => evenementCases(getServer, mockMasaProvider));

describe('TransmissionASRetardController (e2e)', () => {
  beforeEach(() => {
    mockMasaProvider.findTransmissionASRetardSteu.mockResolvedValue({ data: [], total: 0 });
    mockMasaProvider.findTransmissionASRetardScl.mockResolvedValue({ data: [], total: 0 });
    mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
      { ouvrageDepollutionId: 101, ouvrageDepollutionCode: 'STEU_A' },
    ]);
    mockMasaProvider.findSclBatchBySandreCdas.mockResolvedValue([
      { systemeCollecteId: 201, systemeCollecteCode: 'SCL_A' },
    ]);
    mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
      ouvrageDepollutionCodes: ['STEU_A'],
      systemeCollecteCodes: ['SCL_A'],
    });
  });

  it.each([
    ['steu', 'STEU_A'],
    ['scl', 'SCL_A'],
  ])('/suivi-regulier/transmission-as-retard/%s (GET)', async (type, codeSandre) => {
    const res = await request(getServer())
      .get(`/suivi-regulier/transmission-as-retard/${type}`)
      .set('Cookie', ['access_token=valid-token'])
      .query({ year: FIRST_TRANSMISSION_YEAR, page: 1, pageSize: 10, codeSandre })
      .expect(200);

    expect(res.body).toEqual({
      data: [],
      total: 0,
      page: 1,
      pageSize: 10,
    });
  });
});
