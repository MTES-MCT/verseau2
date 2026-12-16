import * as dotenv from 'dotenv';
import path from 'path';

dotenv.config({
  path: path.join(__dirname, '../test.envfile'),
  override: true,
});

import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import type { App } from 'supertest/types';
import { Authentication } from '@authentication/authentication';
import { InfraModule } from '@infra/infra.module';
import { PGBOSS } from '@infra/queue/queue';
import { ThrottlerConfigModule } from '@infra/throttler/throttler.module';
import { MasaProvider } from '@masa/masa.provider';
import { loggerValueMock } from '@shared/logger/logger.mock';
import { LoggerService } from '@shared/logger/logger.service';
import { ApiModule } from '../../src/api/api.module';
import { initTestContainerImports } from '../init/initTestContainer';
import { InfraWithRealDbMockModule } from '../mock/infraWithRealDbMock.module';
import { ConfigServiceTestMock } from '../mock/shared-mocks';
import { getPostgresConnectionUri, startPostgresContainer } from '../testcontainer.config';

type AccessMethods =
  'findIntervenantById' | 'findVSteuSclItvByItvRfa' | 'findSteuBatchBySandreCdas' | 'findSclBatchBySandreCdas';

export function setupSuiviRegulierApi<Methods extends keyof MasaProvider>(
  methods: jest.Mocked<Pick<MasaProvider, Methods>>,
) {
  let app: INestApplication<App>;
  const access: jest.Mocked<Pick<MasaProvider, AccessMethods>> = {
    findIntervenantById: jest.fn(),
    findVSteuSclItvByItvRfa: jest.fn(),
    findSteuBatchBySandreCdas: jest.fn(),
    findSclBatchBySandreCdas: jest.fn(),
  };
  const mockMasaProvider = { ...methods, ...access };

  beforeAll(async () => {
    await startPostgresContainer();
    const moduleFixture = await Test.createTestingModule({
      imports: [...initTestContainerImports(getPostgresConnectionUri()), ApiModule, ThrottlerConfigModule],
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

  beforeEach(() => {
    jest.spyOn(app.get(Authentication), 'validateToken').mockResolvedValue({
      cerbereId: 'test-sub',
      mel: 'test@example.com',
      itvCdn: 200,
      isExpertNational: false,
    });
    access.findIntervenantById.mockResolvedValue({ intervenantId: 1, intervenantSiret: 'SIRET_TEST' });
    access.findVSteuSclItvByItvRfa.mockResolvedValue({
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

  afterAll(async () => {
    await app?.close();
  });

  return { getServer: () => app.getHttpServer(), mockMasaProvider };
}
