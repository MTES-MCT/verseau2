---
name: masa-provider
description: Creates new functionalities that fetch reference data via MasaProvider instead of directly using LanceleauGateway or RoseauGateway.
---

# MasaProvider Skill

Use `MasaProvider` for new reads of live reference data (STEU, ITV, PMO, SCL, droits, auth). Some existing control code, including `ControleV1Service` and `ControleMetierV2Service`, still injects referential gateways directly. Route new reads through the facade.

## Why MasaProvider Exists

`MasaProvider` is the data-access facade for reference data stored in the `lanceleau.*` and `roseau.*` PostgreSQL schemas.

The facade gives callers a stable contract for lookups that may move to the MASA REST API.

```
┌──────────────────┐      ┌──────────────────┐      ┌─────────────────────┐
│  Domain Service  │─────>│   MasaProvider    │─────>│ Roseau / Lanceleau  │
│  (your code)     │      │   (facade)        │      │    data adapters    │
└──────────────────┘      └──────────────────┘      └─────────────────────┘
```

### Rules for New Reference Reads

- Inject `MasaProvider` via `@masa/masa.provider` in domain services.
- Reuse a facade method when possible; add one when you need a new query.
- Keep domain rules and feature-specific authorization in the service.
- Define facade return types in `@masa/masa.dto.ts` so callers do not depend on database entities.

Many facade methods delegate directly. The provider also adapts reference rows to facade DTOs and caches and deduplicates some reads, such as `findVSteuSclItvByItvRfa`.

## Architecture Overview

```
apps/back/src/
  masa/                              # Path alias: @masa/*
    masa.provider.ts                 # Facade service (this is what you inject)
    masa.module.ts                   # NestJS module (imports ReferentielModule)
    masa.dto.ts                      # DTOs returned by MasaProvider methods

  referentiel/                       # Path alias: @referentiel/*
    lanceleau/                       # Lanceleau schema (admin/identity data)
      lanceleau.gateway.ts           # Interface + Symbol (port)
      lanceleau.repository.ts        # TypeORM implementation (adapter)
    roseau/                          # Roseau schema (technical/infra data)
      roseau.gateway.ts              # Shared lookup port
      roseau.repository.ts           # Shared lookup adapter
      # Dedicated pairs (each has .gateway.ts and .repository.ts):
      roseauBilan.*
      roseauConformite.*
      roseauEvenement.*
      roseauTransmission.*
      roseauMesureDeposee.*
      roseauReferentielPointMesure.*
    referentiel.module.ts            # Registers gateway providers
```

**Important**: `@dossier/masa/` is a separate, unrelated concept (MASA webhook integration for file processing). Do not confuse it with `@masa/` (the data facade).

## How to Use MasaProvider in a New Service

### Step 1 -- Import MasaModule in your feature module

```typescript
import { MasaModule } from '@masa/masa.module';

@Module({
  imports: [MasaModule],
  providers: [MyNewService],
})
export class MyFeatureModule {}
```

### Step 2 -- Inject MasaProvider in your service

```typescript
import { Injectable } from '@nestjs/common';
import { MasaProvider } from '@masa/masa.provider';

@Injectable()
export class MyNewService {
  constructor(private readonly masaProvider: MasaProvider) {}

  async doSomething(steuCodes: string[]): Promise<void> {
    const steus = await this.masaProvider.findSteuBatchBySandreCdas(steuCodes);
    // ... business logic using steus
  }
}
```

No `@Inject()` decorator is needed -- `MasaProvider` is a concrete class, not a Symbol-based gateway.

### Step 3 -- If you need new data, add a method to MasaProvider

If `MasaProvider` doesn't expose the data you need yet:

1. **Choose the gateway**: use `LanceleauGateway` for Lanceleau data, the shared `RoseauGateway` for cross-domain Roseau lookups, or the dedicated Roseau pair for a domain-specific query.
2. **Implement the query** in the corresponding repository.
3. **Define the input and result types** in `apps/back/src/masa/masa.dto.ts` as needed.
4. **Add a delegating method** in `MasaProvider`. For a new pair, bind and export the token in `ReferentielModule` and inject it into `MasaProvider`. Follow `RoseauConformiteGateway` for the wiring.

Example for a shared Roseau lookup:

```typescript
// 1. Gateway interface (e.g., roseau.gateway.ts)
export interface RoseauGateway {
  // ... existing methods
  findMyNewData(param: string): Promise<MyNewDto[]>;
}

// 2. Repository implementation (e.g., roseau.repository.ts)
@Injectable()
export class RoseauRepository implements RoseauGateway {
  async findMyNewData(param: string): Promise<MyNewDto[]> {
    // TypeORM query
  }
}

// 3. DTO (masa.dto.ts)
export interface MyNewDto {
  code: string;
  value: number;
}

// 4. MasaProvider pass-through (masa.provider.ts)
// Add a comment block following the existing pattern:
// ---------------------------------------------------------------------------
// CTL0XX — Description of the data purpose
// TODO: Remplacer par appel batch a l'API MASA quand disponible
// ---------------------------------------------------------------------------
async findMyNewData(param: string): Promise<MyNewDto[]> {
  return this.roseauGateway.findMyNewData(param);
}
```

## Real-World Example

The `load()` method in `apps/back/src/dossier/controle/isov1/controleV1DataFetcher.service.ts` batch-loads reference data for several V1 controls. The input extraction helpers are defined in that service.

```typescript
import { MasaProvider } from '@masa/masa.provider';

@Injectable()
export class ControleV1DataFetcherService {
  constructor(private readonly masaProvider: MasaProvider) {}

  async load(fctAssainissement: FctAssainissement): Promise<ControleV1MasaData> {
    const steuCdas = this.extractSteuCdas(fctAssainissement);
    const exploitantRfas = this.extractExploitantRfas(fctAssainissement);

    // Batch fetch in parallel
    const [steus, itvs] = await Promise.all([
      this.masaProvider.findSteuBatchBySandreCdas(steuCdas),
      this.masaProvider.findItvBatchByRfas(exploitantRfas),
    ]);

    // The exploitant links need the STEU and ITV IDs from the first queries.
    const pmoQueries = this.extractPmoQueries(fctAssainissement);
    const sclLinks = this.extractSclLinks(fctAssainissement);
    const expLinks = this.extractExpLinks(fctAssainissement, steus, itvs);
    const [existingPmos, validSclAgaLinks, validExpSteuLinks] = await Promise.all([
      this.masaProvider.checkPmoExistenceBatch(pmoQueries),
      this.masaProvider.checkSclAgglomerationLinksBatch(sclLinks),
      this.masaProvider.checkExpSteuLinksBatch(expLinks),
    ]);

    return { steus, itvs, validExpSteuLinks, existingPmos, validSclAgaLinks };
  }
}
```

## Testing

In tests, mock `MasaProvider` directly -- it's a concrete class:

```typescript
const mockMasaProvider = {
  findSteuBatchBySandreCdas: jest.fn().mockResolvedValue([]),
  findItvBatchByRfas: jest.fn().mockResolvedValue([]),
  // ... mock only the methods your test needs
};

const module = await Test.createTestingModule({
  providers: [MyService, { provide: MasaProvider, useValue: mockMasaProvider }],
}).compile();
```

## Checklist

1. Import `MasaModule` in your feature module
2. Inject `MasaProvider` (not gateways) in your service constructor
3. Check `apps/back/src/masa/masa.provider.ts` for an existing method before extending the appropriate adapter
4. New DTOs go in `@masa/masa.dto.ts`
5. Add a MASA replacement TODO when the lookup is intended to move to that API
6. Keep business rules in the domain service
7. Check changed files without applying fixes using `pnpm --filter back exec eslint <backend-files>` from the repository root. Pass paths relative to `apps/back/`.

## Anti-Patterns

- **Injecting `RoseauGateway` or `LanceleauGateway` in domain services** -- breaks the migration strategy. When MASA API ships, you'd have to update every consumer instead of just `MasaProvider`.
- **Adding business logic to `MasaProvider`** -- put domain rules in the domain service.
- **Using entity types from `@referentiel/` in domain code** -- use DTOs from `@masa/masa.dto.ts` instead. Entities are implementation details that will disappear.
- **Bypassing `MasaProvider` with a dedicated gateway** -- keep the gateway behind the facade.
