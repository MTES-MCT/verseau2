---
name: nestjs-testing
description: Creates unit and e2e tests for NestJS applications using Jest and Supertest. Includes patterns for testing services, controllers, guards, and e2e tests with testcontainers.
---

# NestJS Testing Skill

## Tech Stack

- **Framework**: NestJS with `@nestjs/testing`
- **Testing Framework**: Jest with `ts-jest`
- **HTTP Testing**: Supertest
- **Mocking**: `createMock<T>()` from `@golevelup/ts-jest` for typed deep mocks, plus Jest stubs and spies
- **E2E Database**: `@testcontainers/postgresql` for isolated database tests

## Conventions

- Unit tests alongside source files: `*.spec.ts`
- Backend integration tests under `apps/back/test/`: `*.e2e-spec.ts` for standard E2E, `*.e2e-spec-api-worker.ts` for real queue execution
- Use `createMock<T>()` for injected dependencies with a broad interface, a small `jest.fn()` stub for a narrow dependency, and `jest.spyOn()` to replace one method on an existing instance. Use `jest.mock()` when the boundary is a module import rather than an injected provider.
- Use `beforeEach()` for per-test setup, `beforeAll()`/`afterAll()` for e2e app lifecycle

## Running Tests

Run from the repository root. The workspace scripts supply the Node flags needed by the backend’s ESM dependencies. Paths passed to `--runTestsByPath` are relative to `apps/back/`.

```bash
# All unit tests
pnpm --filter back test:unit

# Standard E2E and architecture tests
pnpm --filter back test:e2e

# API + worker E2E
pnpm --filter back test:e2e:api-worker

# Specific files
pnpm --filter back test:unit --runTestsByPath src/worker/worker.service.spec.ts
pnpm --filter back test:e2e --runTestsByPath test/mesures/mesures.e2e-spec.ts
pnpm --filter back test:e2e:api-worker --runTestsByPath test/dossier/dossier.e2e-spec-api-worker.ts

# Specific test case by name
pnpm --filter back test:unit --runTestsByPath src/worker/worker.service.spec.ts -t "registers every queue worker"
```

## Unit Test Pattern (Service / Controller)

```typescript
import { Test, TestingModule } from '@nestjs/testing';
import { createMock, DeepMocked } from '@golevelup/ts-jest';
import { CatsService } from './cats.service';
import { CatsGateway } from './cats.gateway';

describe('CatsService', () => {
  let service: CatsService;
  let gateway: DeepMocked<CatsGateway>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CatsService,
        {
          provide: CatsGateway,
          useValue: createMock<CatsGateway>(),
        },
      ],
    }).compile();

    service = module.get<CatsService>(CatsService);
    gateway = module.get(CatsGateway);
  });

  it('should return all cats', async () => {
    const expectedCats = [{ id: 1, name: 'Fluffy' }];
    gateway.findAll.mockResolvedValue(expectedCats);

    const result = await service.findAll();

    expect(result).toEqual(expectedCats);
    expect(gateway.findAll).toHaveBeenCalled();
  });

  it('should throw NotFoundException when cat not found', async () => {
    gateway.findOne.mockResolvedValue(null);

    await expect(service.findOne(999)).rejects.toThrow();
  });
});
```

## Guard Test Pattern

```typescript
import { createMock } from '@golevelup/ts-jest';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from './auth.guard';

describe('AuthGuard', () => {
  let guard: AuthGuard;

  beforeEach(() => {
    guard = new AuthGuard();
  });

  it('should return true when user is authenticated', () => {
    const mockContext = createMock<ExecutionContext>({
      switchToHttp: () => ({
        getRequest: () => ({
          user: { id: 'user-123' },
          params: {},
        }),
      }),
    });

    expect(guard.canActivate(mockContext)).toBe(true);
  });

  it('should throw UnauthorizedException when user is not authenticated', () => {
    const mockContext = createMock<ExecutionContext>({
      switchToHttp: () => ({
        getRequest: () => ({ user: undefined }),
      }),
    });

    expect(() => guard.canActivate(mockContext)).toThrow(UnauthorizedException);
  });
});
```

## SQL Queries in E2E Tests

Prefer typed seed helpers from `apps/back/test/createReferentielDataset.ts`: `seedSteu`, `seedResa`, `seedCpy`, `seedStchan`, `seedTltobl`, `seedAga`, etc.

```typescript
// Correct
await seedSteu(dataSource, 1, 'STEU001');
await seedResa(dataSource, 1, 1, 2023, '1313', 100);
```

Extend an existing helper when a reusable fixture needs more columns. For test-specific data that the helpers don't model, use parameterized SQL and clean up those rows between tests. See `test/mesures/mesures.e2e-spec.ts` for fixtures in `verseau.mv_steu_scl_itv`.

## Database Schema in E2E Tests

Use `synchronize: true` unless the test needs real DDL or data shaped by an older schema (unique indexes, foreign keys, legacy rows). Then run the actual migrations, loaded by glob as in production (`src/infra/database/database.module.ts`) — never by named class import, which breaks when migrations are regenerated:

```typescript
migrations: [path.join(__dirname, '../../src/infra/migrations/*{.js,.ts}')],
```

Example: `test/dossier/autosurveillanceExport.e2e-spec-api-worker.ts`.

## Standard E2E (HTTP and Database)

`apps/back/test/jest-e2e.json` uses PostgreSQL Testcontainers and maps pg-boss to a mock. Use [the Mesures spec](../../../apps/back/test/mesures/mesures.e2e-spec.ts) as a working reference:

1. Load `apps/back/test/test.envfile` and set any suite-specific env flags before importing application modules that read configuration. For a spec in `test/<feature>/`, the env file is `../test.envfile` relative to the spec.
2. In `beforeAll()`, call `startPostgresContainer()` and pass `getPostgresConnectionUri()` to `initTestContainerImports()`. Compile with `ApiModule`, override `InfraModule` with `InfraWithRealDbMockModule`, and mock the queue or outbound providers as the test requires.
3. Configure cookie parsing and the relevant authentication setup before `app.init()`. For authorization tests, keep the access guards active and stub token validation with the identity needed for the scenario.
4. Get the `DataSource` from the testing module, create baseline fixtures once, and reseed or clear per-test data in hooks. Close the app in `afterAll()`.

## API + Worker E2E (Real Queue)

Use `test:e2e:api-worker` when the assertion depends on a job being consumed by the worker. `apps/back/test/jest-e2e-api-worker.json` selects `*.e2e-spec-api-worker.ts`. These tests require Docker and use a test PostgreSQL database for real pg-boss execution.

Follow [the Dossier API+worker spec](../../../apps/back/test/dossier/dossier.e2e-spec-api-worker.ts):

1. Load test configuration before application imports. Start pg-boss against the test database and provision queues before the worker starts consuming.
2. Boot `ApiModule` and `WorkerModule` together. Wire `PGBOSS` and `QueueGateway` to the real test queue, and stub external boundaries with the shared test mocks. The Dossier suite installs `AuthenticationMiddleware` after cookie parsing and before `app.init()`.
3. Seed the minimum data for the job. Use `waitForJobCompletion` from `apps/back/test/mock/queueTestHelper.ts` and assert the persisted result or captured outbound call.
4. Stop pg-boss before closing its database dependencies.

## Overrides (E2E)

```typescript
const moduleRef = await Test.createTestingModule({
  imports: [AppModule],
})
  .overrideProvider(CatsService)
  .useValue(createMock<CatsService>())
  .overrideGuard(AuthGuard)
  .useValue({ canActivate: () => true })
  .overrideModule(InfraModule)
  .useModule(MockInfraModule)
  .compile();
```

## Scoped Providers

Request/transient-scoped providers cannot use `app.get()`. Use `app.resolve()` instead:

```typescript
// Will throw: "Request and transient-scoped providers can't be used with get()"
const logger = app.get(LoggerService); // WRONG

// Correct: resolve() returns a promise and creates a new instance
const logger = await app.resolve(LoggerService);
```

## Workflow

1. **Identify**: Determine what needs testing (service, controller, guard, etc.)
2. **Setup**: Choose the test mode and its file suffix
3. **Mock**: Stub the relevant boundaries and keep the behavior under test real
4. **Implement**: Cover success paths, error handling, and edge cases
5. **Validate**: Run the matching workspace script with `--runTestsByPath` as shown above
