# Scanner HTTP contract v2

Backend implementers: this is the canonical standalone wire contract (no shared workspace dependency).

- `POST /scan`, `Authorization: Bearer <ANTIVIRUS_TOKEN>`, `Content-Type: application/octet-stream`. The body is raw file bytes. No multipart or content encoding. Maximum **73,400,320 bytes (70 MiB)**, counted from the stream, including chunked requests. Exactly the limit is allowed. The worker streams the frozen object and checks its byte count against the expected length.
- Optional log metadata: `X-Correlation-Id` (1–64 ASCII letters, digits, underscores or hyphens) and `X-Scan-Filename` (the stored filename as UTF-8, encoded as unpadded base64url). Filenames are limited to 255 UTF-16 code units and must be nonblank and free of path separators, control characters, line separators and bidirectional controls. The scanner omits invalid fields from logs without changing the scan result. Send the filename only; do not send a storage key.
- Every route, including `GET /health/live` and `GET /health/ready`, requires the same token (minimum 32 printable non-space ASCII characters). No public unauthenticated probes.
- Every scan response contains just one field: `{ "verdict": "clean" | "rejected" | "error" }`. The service does not disinfect files.

| HTTP | Verdict | Worker action |
| --- | --- | --- |
| 200 | `clean` | Continue processing the frozen object after the complete upload. |
| 200 or 413 | `rejected` | Stop. Includes malware, encrypted content, and file or scan limits. |
| 503 or 504 | `error` | Retry within the job budget. A busy scanner sends `Retry-After: 1`. |
| 400, 401, 404, 415 or 500 | `error` | Stop with a technical failure. |

Only an explicit JSON `clean` verdict on HTTP 200 permits processing. A missing or malformed response, a timeout, an incomplete upload, or an engine/signature change cannot authorize processing. Scanner diagnostics are logged locally with validated request metadata; they are not sent to the worker. A disconnected scan may still be executing, so the scanner keeps its busy cooldown through the bounded engine scan time.

The worker checks readiness asynchronously at startup and every five minutes (on Scalingo, only the replica whose container name ends in `-1` repeats the check). Each request has a five-second deadline. Three consecutive failures trigger one Sentry event per outage when configured; recovery is logged. Bypassed or unconfigured scanners are skipped. These checks never gate file processing or replace a scan verdict.

`GET /health/live`: 200 `{ "status": "live" }` (process only).
`GET /health/ready`: 200 `{ "status": "ready", "engineVersion": string, "signatureVersion": string, "signatureUpdatedAt": string }` only after clamd PING + VERSION and freshness validation; otherwise an error verdict. Probes share one bounded in-flight check, not an unbounded daemon queue. Readiness is independent of scan-slot availability.

All responses: JSON, `Cache-Control: no-store`, `Connection: close`. Allow time for the initial S3 request and the scanner's `SCAN_TIMEOUT_MS` (default 120000) in the client deadline; Verseau2 uses `ANTIVIRUS_TIMEOUT_MS` (default 150000) for both together. No automatic POST replay. Scan logs include `fileName` and `correlationId` when valid metadata was sent. The scanner does not log file contents, hashes, tokens or detection labels and has no object persistence.
