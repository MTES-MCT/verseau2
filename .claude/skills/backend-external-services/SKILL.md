---
name: backend-external-services
description: Trace, add, or change outbound API and service integrations in the Verseau2 NestJS backend. Use for Brevo email, Mailcatcher, SANDRE, S3, or file transfer when choosing a runtime provider, wiring a local mock, or testing the external service boundary.
---

# Verseau2 backend external services

Paths below are relative to the repository root. Start at the use case or queue handler, follow its injected token to the owning module and factory, then trace the selected adapter to the network. Identify which process (`ApiModule` in `apps/back/src/mainServer.ts` or `WorkerModule` in `apps/back/src/mainWorker.ts`) actually makes the call. A queued request and a completed external side effect are separate outcomes.

## Worked example: Brevo report email

1. `apps/back/src/worker/diffusionRapport/diffusionRapportProcessor.service.ts` prepares `EmailRapportParams` (including the base64 PDF attachment) and calls `NotificationGateway.sendEmail` with `EmailTemplate.RAPPORT`. The report step `SEND_EMAIL_TO_DEPOSANT` is set after enqueueing.
2. `apps/back/src/notification/notification.module.ts` binds `NotificationGateway` to `NotificationProducer`, which enqueues `QueueName.email` with `{ params, template }`. It also registers and exports the separate `EmailProvider` symbol from `email.provider.ts`.
3. `apps/back/src/worker/worker.module.ts` imports `NotificationModule`. `apps/back/src/worker/worker.service.ts` consumes `QueueName.email`, calls `EmailProvider.send(template, params)`, and rethrows failures so the queue can handle them. For the real adapter, `maxRetries: 0` disables Brevo client retries.
4. `apps/back/src/notification/brevo/email.factory.ts` selects the adapter at startup from `EMAIL_PROVIDER` using `ConfigService`; missing or unknown values fail. All three adapters implement the same `EmailProvider` contract and return `{ response, body }`.

| `EMAIL_PROVIDER` | Adapter in `apps/back/src/notification/brevo/` | What runs |
| --- | --- | --- |
| `brevo` | `emailBrevo.provider.ts` | Requires `BREVO_API_KEY`. Maps template, recipients, parameters, optional sender/subject, and attachments to Brevo's transactional send call. |
| `mock` | `emailBrevoMock.provider.ts` | Returns a synthetic success. No Brevo client, credentials, SMTP, or network. Use for offline development and isolated E2E. |
| `mailcatcher` | `emailBrevoCatcher.provider.ts` | Requires `BREVO_API_KEY` and fetches the real Brevo template. Substitutes parameters locally and sends via SMTP to `MAILCATCHER_HOST` / `MAILCATCHER_PORT` (defaults `localhost` / `1025`). The local Compose inbox is on port `1080`. From a container, make sure the worker can reach the configured SMTP host. |

`apps/back/example.env` shows the settings, `apps/back/test/test.envfile` selects `mock`, `devops/local/docker-compose.yml` supplies Mailcatcher, and `e2e/scripts/run.mjs` explicitly selects `mock` for the isolated browser stack. Mailcatcher is useful for inspecting rendered email and attachments locally, but it is not an offline Brevo mock.

## Choose the adapter and mock shape

- **Application behavior without network:** Use a separate deterministic implementation of the same port, as with `EmailBrevoMockProvider`. A stateful fake can exercise more of the workflow: `apps/back/src/dossier/dossier.module.ts` selects `SandreMockService` when `USE_SANDRE_MOCK=true`. The mock in `apps/back/src/dossier/controle/technique/sandre/sandre.mock.service.ts` implements submit/poll with in-memory task results; choose `SANDRE_MOCK_BEHAVIOR=conformant` or `non-conformant` for predictable tests. Keep a single worker when using this mock, since another process cannot read its map.
- **Protocol behavior with a local service:** `apps/back/src/infra/s3/s3.factory.ts` with `S3_PROVIDER=mock` still sends S3 requests to Adobe S3Mock. `s3.provider.mock.ts` prepares the bucket and can sign browser upload URLs against `S3_PUBLIC_ENDPOINT` while backend requests use `S3_ENDPOINT`. Sign with the browser-reachable hostname directly; changing it afterward breaks the signature.
- **Separate destinations and configuration:** `apps/back/src/infra/agentVerseauClient/agentVerseauClient.factory.ts` selects the Agent Verseau mock with `SFTP_PROVIDER=mock`; `apps/back/src/infra/agenceEauClient/agenceEauClient.factory.ts` selects the agency mock with `SFTP_AGENCY_PROVIDER=mock`. Use the setting for the destination actually called.

## Add or change an integration

1. Reuse an existing port if it owns the operation. For a new boundary, follow `EmailProvider`: define a typed interface and a same-name symbol, inject it into the consumer, and keep SDK requests, authentication, and response/error translation inside the real adapter. Put feature-specific integrations with their feature; use `apps/back/src/infra/` for shared infrastructure.
2. Bind the token once in the owning module. Use a factory when the process must choose an implementation at startup; export the token when another module needs it and import the owning module in each runtime that calls it. Prefer configuration through `ConfigService` for new factories. Select the mock before constructing the real client or requiring its credentials. Validate inputs for the selected mode and keep the mode explicit; never hide a production configuration error by falling back to a fake.
3. Keep the same observable contract across implementations. Choose a deterministic fake for application behavior, and use an isolated protocol fake or emulator when serialization, response parsing, or transport is what matters. Add settings to `apps/back/example.env` and update the applicable test env, Compose stack, or `e2e/scripts/run.mjs` when the integration affects those entry points.
4. Decide who owns timeouts and retries. For queued writes, consider whether an accepted request with a lost response could be repeated; use an upstream idempotency key or reconciliation where supported. Propagate failures that should fail the job, and distinguish enqueueing, processing, and delivery when reporting status. Log useful context such as job IDs and status without credentials, full payloads, recipient addresses, or attachments.

## Verify the boundary you changed

- **Business logic:** Stub the token the caller injects. `apps/back/test/dossier/dossier.e2e-spec-api-worker.ts` overrides `NotificationGateway` with `NotificationGatewayTestMock` from `apps/back/test/mock/shared-mocks.ts` to assert report recipients, template, and attachment arguments. That override intercepts `sendEmail` before an email job is enqueued.
- **Queue handler:** Exercise the `email` handler with a stubbed `EmailProvider`. `apps/back/src/worker/worker.service.spec.ts` shows the handler and logging checks. Verify expected arguments and failure propagation when changing this boundary.
- **Factory or wire behavior:** Test that the expected implementation is selected and the offline mode works without external secrets. Exercise the real adapter with a mocked transport or a local protocol fake, checking the request and response/error mapping. `apps/back/src/dossier/controle/technique/sandre/sandre.service.spec.ts` is an example of a real adapter tested at the HTTP client boundary. An always-success mock cannot verify request mapping or provider rejection.

Run focused checks from the repository root:

```sh
pnpm --filter back test:unit worker.service.spec.ts diffusionRapportProcessor.service.spec.ts sandre.service.spec.ts s3.factory.spec.ts
pnpm --filter back test:e2e:api-worker --runTestsByPath test/dossier/dossier.e2e-spec-api-worker.ts
```

Use the API+worker command when crossing the queue boundary; it requires Docker and the backend test database setup. For browser-stack changes, see [the E2E guide](../../../e2e/README.md) and run `pnpm test:e2e`. For incoming routes or database gateways, use `backend-api-layers`; for Nest test setup, use `nestjs-testing`.
