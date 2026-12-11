---
name: job-processor
description: Create or change a Verseau2 worker job processor - pg-boss job contract, isFinalAttempt retry semantics, DataSource transactions, worker registration in WorkerService, log style, and unit tests. Use when adding a queue consumer under apps/back/src/worker/ or changing the failure/retry behavior of an existing one.
---

# Verseau2 job processors

Paths are relative to the repository root. Reference processors: `apps/back/src/worker/controleMetier/controleMetierProcessor.service.ts` (transaction + `isFinalAttempt`), `apps/back/src/worker/controleSandre/controle-sandre-upload.processor.service.ts` (`isFinalAttempt` + always-rethrow), `apps/back/src/worker/controleSandre/controle-sandre-poll.processor.service.ts` (self-managed requeue).

## The pieces of a job

1. **Queue name** — add the enum entry in `apps/back/src/infra/queue/queue.ts` (`QueueName`). Names are snake_case (`controle_sandre_upload`); they are a public contract, do not rename them.
2. **Job data type** — keep it flat; `QueueService.send` automatically enriches it with `correlationId`. Declare it locally in the processor file when a single processor owns it (`type ControleMetierJob = { ... }`); when several producers or features share the payload, export it from `@queue/queue` (`EmailJobData`, `DiffusionRapportJobData`) or from the owning domain (`SandrePollJob`).
3. **Producer** — any service injects `@Inject(QueueGateway) queueService: Queue` and calls `send(QueueName.x, data, options?)`. Pass `startAfter` (seconds or Date) for delayed jobs. Keep the producer thin; interpretation belongs to the processor.
4. **Processor** — class under `apps/back/src/worker/<feature>/` implementing `AsyncTask<JobType>` (`apps/back/src/worker/asyncTask.ts`: a single `process(data)` method). Match the filename convention of the neighboring processors in the same area (`controleMetierProcessor.service.ts` vs `controle-sandre-upload.processor.service.ts` — both styles exist).
5. **Registration** — add the processor to `WorkerModule` providers, then a `case` in `WorkerService.onModuleInit` (`apps/back/src/worker/worker.service.ts`): `queueService.work<JobType>(queueName, options, handler)` with `options = { batchSize: 1, includeMetadata: true }`. `includeMetadata: true` is required for `isFinalAttempt`.

## Worker handler wiring (copy this shape)

The handler in `worker.service.ts` must always: build the job context, run inside `cls.runWith({ correlationId, jobContext }, ...)` for log continuity, wrap with `logJobStarted` / `logJobCompleted` / `logJobFailed`, and rethrow so pg-boss marks the job failed and retries it.

When the processor needs retry awareness, compute it at dispatch from pg-boss job metadata — never trust `retryCount`/`retryLimit` inside job data:

```ts
const result = await this.controleMetierProcessorService.process({
  ...job.data,
  isFinalAttempt: isFinalAttempt(job), // from @queue/queue.service
});
```

## process() structure

Write `process()` linearly, top to bottom. No deferred closures, no callbacks executed after the catch:

1. **Mark the depot in progress** — first statement: `depotService.update(depotId, { status: EN_COURS_DE_TRAITEMENT, step: <step>_IN_PROGRESS })`.
2. **`try` block: the happy path.** Download / parse / compute, then persist the outcome (`depotService.update`), then await follow-up enqueues inline at the end of the branch. A follow-up enqueue failure must land in the same catch as any other technical failure — never enqueue after the catch.
3. **`catch` block: the single failure exit.** Log, branch on `isFinalAttempt`, persist a technical rejection only on the final attempt, and choose the queue outcome deliberately — return after persisting the rejection, or rethrow so pg-boss records the job as failed (see below).

### Business failure vs technical failure

- **Business failure** (controls ran and produced `EvenementType.ERREUR`) is not an exception: handle it inside the `try` with explicit `if (allSuccess) ... else ...`, reject the depot (`REJETE`, `ControleStatus.FAILED`) and enqueue the rapport diffusion job.
- **Technical failure** (S3 unavailable, parser crash, DB timeout) is an exception. On the final attempt: persist the technical-error artefact if one exists (`CTL_TECHNICAL_ERROR` controle, error `E2_999`), then reject the depot with the specific `DepotError` and **no rapport**. On a non-final attempt: rethrow without adding a technical rejection or technical-error controle. Earlier commits, including a business rejection, still stand (see "What a retry repeats").

### isFinalAttempt

```ts
async process({ depotId, filePath, isFinalAttempt = true }: ControleMetierJob): Promise<void> {
```

- Default `= true` is a fallback for direct calls (unit tests, manual invocations). `WorkerService` always derives the flag from pg-boss job metadata, including for payloads enqueued before the flag existed — the default does not protect in-flight jobs and is not a stuck-depot guarantee (see "Limits of final-attempt handling").
- `if (!isFinalAttempt) throw error;` — skip the technical rejection and technical-error controle while retries remain.
- Log wording must not assume the failure is transient: say "failed on a non-final attempt, pg-boss will retry", not "transient failure".
- Do not pass `retryCount`/`retryLimit` through job data; `isFinalAttempt(job)` in `queue.service.ts` reads pg-boss metadata: `(retryCount ?? 0) >= (retryLimit ?? 0)`.

### What a retry repeats

A retried attempt re-runs `process()` from the top; writes committed before the failure point persist, and external calls made before it repeat. Check every write and external call against this:

- The in-progress `depotService.update` runs again on each attempt (idempotent overwrite).
- A failure that aborts `dataSource.transaction` rolls back that transaction's writes. A failure after commit leaves them in place. In `controle_metier`, the V1 and V2 control rows commit before either follow-up enqueue. If the enqueue throws, a retry runs the controls again and can insert duplicate rows.
- The depot outcome also commits before the enqueue: it can be at `CONTROLE_COMPLETED` if the SANDRE enqueue fails, or already `REJETE` if the rapport enqueue fails after a business rejection. The non-final `catch` does not undo that outcome. The unit spec covers the `CONTROLE_COMPLETED` case.
- External calls before the failure point repeat (S3 download, SANDRE upload): they must be read-only or idempotent on the far side.

When the writes and the follow-up job must commit or roll back together, include all affected writes in the same transaction, including any result inserts that would otherwise be duplicated on retry. For the enqueue, follow `DepotUploadRepository.transaction` (`apps/back/src/dossier/depot/depotUpload.repository.ts`): its `send` inserts the pg-boss job through the same TypeORM transaction manager (pg-boss `db: { executeSql }` send option).

### Limits of final-attempt handling

Final-attempt cleanup is best effort, not a guarantee of terminal depot state:

- The in-progress `depotService.update` runs before the `try`. If it throws on the final attempt, the terminal rejection is skipped and the error propagates.
- A worker crash or job expiration (`expireInSeconds`) can exhaust retries without `process()` ever seeing a final attempt — the depot then stays at its last persisted step and nothing backfills it.

State these gaps when a flow claims a guaranteed terminal state.

### Queue outcome of the final attempt

Decide what pg-boss records after a final-attempt technical failure, independently of the depot outcome:

- **Return** after persisting the terminal rejection (controle_metier): the job completes; the worker logs completion.
- **Rethrow** (controle_sandre_upload): the job is recorded failed; the worker logs failure.

Assert the chosen queue outcome in the spec, not just the depot state.

### Transactions

For work that must be atomic across several writes, use `DataSource.transaction` and pass the `manager` down — there is no transactional-decorator library:

```ts
const { allSuccess, resultsV1, resultsV2 } = await this.dataSource.transaction(async (manager) => {
  const resultsV1 = await this.controleV1Service.execute(depotId, xmlObj, manager);
  ...
  return { allSuccess, resultsV1, resultsV2 };
});
```

Repository/gateway methods that participate take an optional `manager` parameter. Keep side effects outside the transaction when they must survive a rollback independently.

### When not to use pg-boss retries

For long waits (polling an external service), do not hold the job or burn pg-boss retries: succeed, and re-enqueue a new job with an incremented counter in its data (`attemptCount` + `MAX_ATTEMPTS` + `startAfter`, see the SANDRE poll processor). Reserve pg-boss retries (`retryLimit`, `retryDelay`, `retryBackoff`) for short-lived technical failures.

## Queue options

Per-queue overrides live in `queueOptions` in `apps/back/src/infra/queue/queue.provider.ts` (applied on startup via `createQueue`/`updateQueue`). pg-boss 12 defaults: `retryLimit: 2`, `retryDelay: 0`, `expireInSeconds: 900`. `controle_metier` currently relies on the defaults; only add an entry when you deliberately change effective behavior (e.g. `retryDelay: 30, retryBackoff: true` for spaced retries).

## Log style

- `this.logger.setContext(<ProcessorClass>.name)` in the constructor.
- Message pattern: `` `Depot ${depotId} - <what happened>` ``, second argument structured fields (`{ fileSize, acceptationStatus, attemptCount }`), not string interpolation of objects.
- `log` for operational milestones, `debug` for high-frequency/noise steps (the poll processor logs at debug), `error` with the error object for failures.

## Tests

- Spec file next to the source: `<processor>.spec.ts`. Build the module with `Test.createTestingModule`, mock ports with plain `jest.fn()` objects cast to the port type, and use `loggerProviderMock` / `loggerValueMock` from `@shared/logger/logger.mock` to assert log calls.
- Cover four paths: success (follow-up `send` called with expected data), business failure (rejection + rapport job, no throw), technical failure on the final attempt (`isFinalAttempt: true` or omitted → terminal `depotService.update` with the `DepotError`, no rapport), and technical failure on a non-final attempt (`isFinalAttempt: false` → `rejects.toThrow`, no technical rejection). For a non-final failure before the outcome update, expect only the in-progress update; for a follow-up enqueue failure after commit, expect the outcome update to have already run.
- Update `apps/back/src/worker/worker.service.spec.ts`: the `it.each` failure test asserts processors are called with `{ ...job.data, isFinalAttempt: false }`.
- Run with `pnpm --filter back test:unit --runTestsByPath <spec paths>` (no `--` separator before Jest flags: with it, pnpm swallows them — `--listTests` then runs the tests instead of listing them) and `pnpm --filter back exec tsc --noEmit -p tsconfig.json` from `apps/back`. E2E suites in `apps/back/test/`: `dossier.e2e-spec-api-worker.ts` overrides the PGBOSS provider (queues created with `retryLimit: 0`), while `queue-lifecycle.e2e-spec-api-worker.ts` uses the production provider — check both when queue wiring changes.

Related skills: `backend-conventions` for naming and layer ownership, `nestjs-testing` for the general NestJS test patterns.
