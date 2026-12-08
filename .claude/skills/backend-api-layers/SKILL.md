---
name: backend-api-layers
description: Trace, review, add, or change a Verseau2 backend endpoint across its shared route contract, NestJS controller, domain service, gateway, repository, and module wiring. Use for both application-owned data and Roseau/Lanceleau data accessed through MasaProvider.
---

# Verseau2 backend API layers

Paths below are relative to the repository root.

## Trace the existing flow

Start with the HTTP verb and path. Find the route in `packages/dossier/src/routes/`, match it to the controller handler, then follow the service call to the injected gateway token and its module binding. Check callers and tests before changing a shared signature. The API bootstrap in `apps/back/src/mainServer.ts` adds `/api`; keep that prefix out of the shared contract and controller decorators.

## Layer responsibilities

- **Shared route (`*.routes.ts`):** Define the verb, path, and applicable Zod `params`, `query`, `body`, and `response` schemas with `as const satisfies RouteDefinition`. Reuse DTO schemas and shared pagination helpers; export the contract through `packages/dossier/src/index.ts` (`@lib/dossier`).
- **Controller (`*.controller.ts`):** Bind the HTTP verb and path with Nest decorators and keep them aligned with the shared contract. Apply the appropriate class- or method-level guards, validate inputs with `ZodValidationPipe` using the contract schemas, and type the handler with `RouteParams`, `RouteQuery`, `RouteBody`, and `RouteResponse` as applicable. Read identity and access scope from `CustomRequest`; pass typed inputs to the service and handle HTTP response mapping, status, or file headers here.
- **Service (`*.service.ts`):** Coordinate the use case: apply business rules, narrow requested filters to the caller's authorized scope, orchestrate dependencies, and shape the result. Take typed arguments rather than the HTTP request. Reuse an existing service or port where it already owns the behavior.
- **Gateway (`*.gateway.ts`):** Define the persistence port as a TypeScript interface and export a same-name `Symbol` as the injection token. Use domain models or typed data-access filters and rows; keep SQL and HTTP types out of the port. The consumer injects the token with `@Inject(XGateway)`.
- **Repository (`*.repository.ts`):** Implement the gateway in an `@Injectable()` adapter. Own TypeORM/SQL, joins, persistence mapping, and transaction or locking mechanics. Return models or typed rows rather than exposing database internals to the controller.
- **Module (`*.module.ts`):** Register controllers and services in the feature module. Bind `{ provide: XGateway, useClass: XRepository }` in the module that owns the adapter. Export the token or service when a different module consumes it, and import that module in the consumer. Confirm new HTTP modules are reachable from `ApiModule`.

`RouteResponse` types the JSON result; it does not install a runtime response validator. `apiCall` parses non-empty JSON without validating it against the response schema. For CSV or binary responses, follow the feature's download pattern: a shared path and input schema, HTTP headers/body in the controller, and the frontend download helper where applicable.

## Choose the data-access path

### Application-owned data: inject the domain gateway

Example: `GET /api/depot`.

1. `listDepots` in `packages/dossier/src/routes/depot.routes.ts` defines the response as an array of `DepotDto`.
2. `DepotController.listMyDepots` in `apps/back/src/dossier/depot/depot.controller.ts` resolves the current user's intervenant, calls `DepotService.findByItvCdn`, and maps the returned models to HTTP DTOs.
3. In `apps/back/src/dossier/depot/`, `depot.service.ts` injects the `DepotGateway` token from `depot.gateway.ts`. `depot.repository.ts` implements it with TypeORM and maps `DepotEntity` to `DepotModel`.
4. `apps/back/src/dossier/dossier.module.ts` binds `DepotGateway` to `DepotRepository`. The existing list handler has a guard-test exception; use the appropriate guards for new handlers.

### Live reference data: use `MasaProvider`

Example: `GET /api/suivi-regulier/bilan/steu`.

1. `listBilanSteu` in `packages/dossier/src/routes/bilan.routes.ts` defines query filters, pagination, sorting, and the paginated result.
2. `BilanController.listBilanSteu` in `apps/back/src/suivi-regulier/bilan/bilan.controller.ts` uses `MeGuard` and `HasUserAccessToOuvragesGuard`, validates the query, and passes the guard-provided `authorizedSteuCdas` to `BilanService`.
3. In `apps/back/src/suivi-regulier/bilan/bilan.service.ts`, the service intersects the requested ouvrage with the authorized codes, resolves them to internal IDs, and calls `MasaProvider.findBilanSteu` with typed filters. It also supplies `page` and `pageSize` in the HTTP result.
4. `apps/back/src/masa/masa.provider.ts` delegates to `RoseauBilanGateway`. The gateway in `apps/back/src/referentiel/roseau/roseauBilan.gateway.ts` uses filters and rows from `@masa/masa.dto`; `roseauBilan.repository.ts` maps the query result to `{ data, total }`.
5. `ReferentielModule` binds and exports `RoseauBilanGateway`. `MasaModule` imports `ReferentielModule` and exports `MasaProvider`; `BilanModule` imports `MasaModule`.

For new Roseau or Lanceleau access, keep domain services on `MasaProvider` and business interpretation in the service. In list queries, apply scope and filters to both the count and page queries before pagination, bind filter values, and map allowed sort keys to known SQL columns. An empty authorized scope must never turn into an unrestricted query.

## Change and verify

1. Decide which layer owns the behavior. Trace both the request and response types across the boundary you change. If a public field changes, update the shared schema, the producing mapper or service, and affected consumers together.
2. Check injection token, provider binding, imports, and exports. When a constructor gains a dependency, update tests that assemble the module manually.
3. Run focused checks with `pnpm`: `pnpm --filter @lib/dossier test route.types.spec.ts` for the shared route helpers; `pnpm --filter back test:unit <feature>.service.spec.ts` for service behavior. Prefer existing tests for the endpoint and its edge cases.
4. For HTTP or SQL behavior, run the relevant backend E2E spec with `pnpm --filter back test:e2e <feature>.e2e-spec.ts` in the database test environment. The architecture suite at `apps/back/test/architecture/Architecture.spec.ts` checks repository/gateway dependencies, controller placement, and guard declarations; it is included in the backend E2E configuration.

Related skills: `fullstack-route` for frontend API wrappers and hooks, `masa-provider` for new reference lookups, and `extract-roseau-gateway` for moving an existing Roseau query into a dedicated adapter.
