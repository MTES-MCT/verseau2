---
name: backend-conventions
description: Name and place files, classes, methods, and types in the Verseau2 back app. Use when adding, reviewing, renaming, or splitting backend code, or deciding which layer owns a responsibility across HTTP, domain logic, persistence, integrations, and workers.
---

# Verseau2 backend naming and separation of concerns

Paths are relative to the repository root. Start in the feature that owns the behavior under `apps/back/src/`. Check its callers and nearest equivalent files before choosing a name or adding a layer.

## Name things by domain and role

- Use `camelCase` for TypeScript file stems and `PascalCase` for exported classes and types. Use the same feature stem with a role suffix: `roseauBilan.gateway.ts` → `RoseauBilanGateway`, `roseauBilan.repository.ts` → `RoseauBilanRepository`. Match the surrounding directory convention: both `fileProcessor/` and `suivi-regulier/` exist.
- Keep the feature's domain vocabulary: `Depot`, `BilanSteu`, `DroitsDepot`. Qualify identifiers when the distinction matters: `authorizedSteuCdas` are SANDRE codes, `steuCdns` are internal IDs, and `intervenantSiret` identifies an establishment. Preserve established spellings in public contracts, job names, and database mappings.
- Use verbs that describe the operation and its scope: `listBilanSteu` for a collection, `findDepotById` for a lookup, `exportBilanSteuCsv` for an export. For conversions, name the actual input and output: `mapDepotEntityToModel` for `DepotEntity` → `DepotModel`, or `mapDepotModelToDto` for `DepotModel` → `DepotDto`. The existing `mapDepotEntityToDepotDto` takes a model; follow its signature when calling it.
- Use relative imports within a feature and existing path aliases across feature boundaries where available, such as `@dossier`, `@masa`, or `@infra`. Keep unit tests next to their source as `*.spec.ts`; backend integration tests live in `apps/back/test/` as `*.e2e-spec.ts` or `*.e2e-spec-api-worker.ts`.

## Put behavior where it belongs

- **HTTP — `*.controller.ts`, `*.guard.ts`, shared `*.routes.ts`:** Keep HTTP routing, request validation, identity extraction, and response mapping or headers at the HTTP boundary. Declare the appropriate guards for endpoints; guards check access and can supply the authorized scope. Keep shared API schemas and DTOs in `packages/dossier`, and pass typed inputs and scope to the service.
- **Use case — `*.service.ts`:** Apply business rules, intersect requested filters with authorized scope, and coordinate dependencies. Take typed arguments rather than a request object. Keep feature-specific rules and helpers in the feature. When separating a service, name the use case it owns, such as `DepotUploadService` or `DroitsDepotService`.
- **Persistence — `*.gateway.ts`, `*.repository.ts`, `*.entity.ts`:** Define a port with an interface and same-name symbol, such as `DepotGateway`. Inject the token and bind it to the repository in the owning module. Repositories implement the port and own SQL, ORM queries, row mapping, and transaction or lock mechanics. Entities describe persistence; prefer domain models or typed rows and filters on new port signatures.
- **Data shapes and mappings — `*.model.ts`, `*.dto.ts`, `*.mapper.ts`:** Keep the internal model, stored entity, and API DTO distinct when they represent different shapes. Map entity or raw query rows at the persistence boundary and public DTOs at the HTTP boundary. Explicitly select public fields. `apps/back/src/masa/masa.dto.ts` also contains internal reference-data filters and rows; its suffix does not make them public API contracts.
- **Reference data and integrations — `*.provider.ts`, `*.factory.ts`, `*.mock.ts`:** Use `MasaProvider` for new Roseau or Lanceleau lookups. Keep business interpretation in the calling service and source-specific queries in the referential adapter. For outbound integrations, reuse the existing port, keep protocol and vendor details in the adapter, and select real or mock implementations in module wiring or a factory. Give mocks the same contract as the real implementation.
- **Background jobs — `*.producer.ts`, `*ProcessorService`:** A producer publishes a typed job through the queue port, as `NotificationProducer` does. A processor under `apps/back/src/worker/` consumes it and coordinates the work through domain services and ports. Keep queue transport in `apps/back/src/infra/queue/` and worker registration in `WorkerService`/`WorkerModule`. Match nearby processor filenames, such as `fileProcessor.service.ts`.
- **Composition — `*.module.ts`:** Register controllers and providers, bind tokens, and export only what other modules consume. Check the feature is reachable from `ApiModule` for HTTP or `WorkerModule` for jobs. Keep controllers out of `infra/` and `worker/`.

## Trace examples

- **Application-owned data:** In `apps/back/src/dossier/depot/`, `DepotController` calls `DepotService`, which injects `DepotGateway`. `apps/back/src/dossier/dossier.module.ts` binds it to `DepotRepository`, which maps `DepotEntity` to `DepotModel`.
- **Live reference data:** `apps/back/src/suivi-regulier/bilan/bilan.service.ts` applies the caller's scope and builds typed filters. `MasaProvider` delegates to `RoseauBilanGateway`, implemented by `RoseauBilanRepository` in `apps/back/src/referentiel/roseau/`.
- **Queued work:** `apps/back/src/notification/notification.producer.ts` publishes the email job; `apps/back/src/worker/worker.service.ts` registers its handler. Sending happens in the worker through the email port.

## Check the change

1. Follow the normal entry point to the owning service, port, and implementation. When moving or renaming code, check imports, injection bindings, consuming modules, and tests. Preserve public route paths, DTO fields, and queue names unless the change explicitly includes that contract.
2. Keep the change local. Add a named service, port, or mapper when it owns a distinct use case or boundary; reuse an existing one when it already owns the behavior.
3. Run focused unit tests with `pnpm --filter back test:unit <feature>.spec.ts`. For dependency or controller placement changes, run `pnpm --filter back test:e2e Architecture.spec.ts` with the backend E2E environment. `apps/back/test/architecture/Architecture.spec.ts` checks selected suffix-based dependencies, controller placement, and guard declarations. Review the boundaries directly as well: some legacy dependencies are allowed and the broad service-dependency rule is skipped.

Related skills: `backend-api-layers` for HTTP endpoints, `job-processor` for queue consumers, `masa-provider` for reference lookups, `backend-external-services` for outbound adapters, and `nestjs-testing` for backend tests.
