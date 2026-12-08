---
name: extract-roseau-gateway
description: Moves domain-specific methods from the shared RoseauGateway/RoseauRepository to a dedicated pair in the same folder.
---

# Extract Roseau Gateway Skill

Move related methods from the shared `RoseauGateway` / `RoseauRepository` to a dedicated pair in `referentiel/roseau/`. Reuse the destination pair if it already serves that domain. The steps below cover creating a new pair; skip new provider wiring when reusing one.

## When to Use

- `roseau.gateway.ts` and `roseau.repository.ts` still contain a group of methods owned by a specific domain
- Cross-domain lookups should stay in the shared pair

## Architecture

```
apps/back/src/referentiel/roseau/
  roseau.gateway.ts                  # Shared interface
  roseau.repository.ts               # Shared implementation
  roseau<Domain>.gateway.ts          # Domain interface + Symbol
  roseau<Domain>.repository.ts       # Domain implementation
```

The `MasaProvider` facade is updated to inject the new gateway alongside the existing `RoseauGateway`.

```
Domain Service --> MasaProvider --> roseau<Domain>Gateway (new)
                               \-> RoseauGateway (existing, smaller)
```

## Step-by-Step

### Step 1 -- Create the new gateway interface

File: `apps/back/src/referentiel/roseau/roseau<Domain>.gateway.ts`

```typescript
import { <FiltersType>, <RowType> } from '@masa/masa.dto';

export interface Roseau<Domain>Gateway {
  findSomething(filters: <FiltersType>): Promise<{ data: <RowType>[]; total: number }>;
  findSomethingElse(filters: <OtherFiltersType>): Promise<{ data: <OtherRowType>[]; total: number }>;
}

export const Roseau<Domain>Gateway = Symbol('Roseau<Domain>Gateway');
```

Key points:

- Same pattern as `RoseauGateway`: interface + Symbol export with the same name
- Import DTOs from `@masa/masa.dto` (not from entity files)

### Step 2 -- Create the new repository implementation

File: `apps/back/src/referentiel/roseau/roseau<Domain>.repository.ts`

```typescript
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Roseau<Domain>Gateway } from './roseau<Domain>.gateway';
import { <FiltersType>, <RowType> } from '@masa/masa.dto';

// Move raw row interfaces here (they were private to roseau.repository.ts)
interface SomeRawRow {
  // ...
}

@Injectable()
export class Roseau<Domain>Repository implements Roseau<Domain>Gateway {
  constructor(private readonly dataSource: DataSource) {}

  async findSomething(filters: <FiltersType>): Promise<{ data: <RowType>[]; total: number }> {
    // Move the full method body from RoseauRepository
  }
}
```

Key points:

- Preserve the dependencies used by the moved methods. If they use an injected entity repository, keep that entity registered in `ReferentielModule`.
- Move private raw row types used only by the extracted methods. Preserve the query behavior.

### Step 3 -- Remove methods from roseau.gateway.ts and roseau.repository.ts

1. In `roseau.gateway.ts`: remove the method signatures and any DTO imports that are no longer used
2. In `roseau.repository.ts`: remove the method implementations and any raw row interfaces/imports that are no longer used

### Step 4 -- Update MasaProvider

In `apps/back/src/masa/masa.provider.ts`:

1. Add import:

```typescript
import { Roseau<Domain>Gateway } from '@referentiel/roseau/roseau<Domain>.gateway';
```

2. Add constructor injection:

```typescript
constructor(
  @Inject(RoseauGateway) private readonly roseauGateway: RoseauGateway,
  @Inject(Roseau<Domain>Gateway) private readonly roseau<Domain>Gateway: Roseau<Domain>Gateway,
  // ... existing injections
) {}
```

3. Delegate to the new gateway without changing the facade method's signature or result mapping:

```typescript
async findSomething(filters: FiltersType): Promise<{ data: RowType[]; total: number }> {
  return this.roseau<Domain>Gateway.findSomething(filters);
}
```

### Step 5 -- Wire up in referentiel.module.ts

In `apps/back/src/referentiel/referentiel.module.ts`:

```typescript
import { Roseau<Domain>Gateway } from './roseau/roseau<Domain>.gateway';
import { Roseau<Domain>Repository } from './roseau/roseau<Domain>.repository';

@Module({
  providers: [
    { provide: RoseauGateway, useClass: RoseauRepository },
    { provide: Roseau<Domain>Gateway, useClass: Roseau<Domain>Repository },  // ADD
    // ...
  ],
  exports: [RoseauGateway, Roseau<Domain>Gateway, LanceleauGateway],         // ADD to exports
})
```

### Step 6 -- Update test wiring

Search for `MasaProvider` in tests. Add the new gateway binding wherever a test manually wires the real `MasaProvider` instead of importing the production wiring:

```bash
grep -rnw --include="*.spec.ts" --include="*.e2e-spec*.ts" "MasaProvider" apps/back/src/ apps/back/test/
```

For tests using `useExisting: RoseauRepository` pattern:

```typescript
import { Roseau<Domain>Gateway } from '@referentiel/roseau/roseau<Domain>.gateway';
import { Roseau<Domain>Repository } from '@referentiel/roseau/roseau<Domain>.repository';

// Add to providers:
Roseau<Domain>Repository,
{ provide: Roseau<Domain>Gateway, useExisting: Roseau<Domain>Repository },
```

Tests that replace `MasaProvider` with a mock (such as `useValue`) do not need its constructor dependencies.

## Checklist

1. [ ] Create `roseau<Domain>.gateway.ts` (interface + Symbol)
2. [ ] Create `roseau<Domain>.repository.ts` (implementation + raw row types)
3. [ ] Remove methods and unused imports from `roseau.gateway.ts`
4. [ ] Remove methods, raw row types, and unused imports from `roseau.repository.ts`
5. [ ] Update `masa.provider.ts` (import, inject, delegate)
6. [ ] Register + export in `referentiel.module.ts`
7. [ ] Update tests that wire the real `MasaProvider` manually
8. [ ] Run `pnpm test` -- all suites must pass

## Naming Convention

Use the camelCase domain name appended to `roseau`. Existing extractions include:

- `roseauTransmission.gateway.ts` / `RoseauTransmissionGateway`
- `roseauConformite.gateway.ts` / `RoseauConformiteGateway`
- `roseauBilan.gateway.ts` / `RoseauBilanGateway`
- `roseauEvenement.gateway.ts` / `RoseauEvenementGateway`

## Anti-Patterns

- **Putting the new gateway outside `referentiel/roseau/`** -- these are still roseau data access concerns, keep them co-located
- **Changing the MasaProvider public API** -- this is a pure internal refactor; consumers must not be affected
- **Forgetting to export from referentiel.module.ts** -- MasaModule imports ReferentielModule and needs visibility on the new Symbol
- **Forgetting manual test bindings** -- a test that wires the real `MasaProvider` needs the new gateway token in its module
