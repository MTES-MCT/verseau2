import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rename, rm, unlink } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createScannerServer, type Metric } from '../src/server.ts';

const scanBody = Buffer.from('inert test body');
const scanBodyLength = Buffer.alloc(4);
scanBodyLength.writeUInt32BE(scanBody.length);
const streamChunk = Buffer.concat([Buffer.from('zINSTREAM\0'), scanBodyLength, scanBody]);
const streamWithTerminator = Buffer.concat([streamChunk, Buffer.alloc(4)]);
const [weekday, day, month, year, time] = new Date().toUTCString().replace(',', '').split(' ');
const engineVersionReply = `ClamAV 1.4.6/12345/${weekday} ${month} ${day} ${time} ${year}\0`;

async function startScanner(t: TestContext, scanTimeoutMs = 1000) {
  const directory = await mkdtemp(join(tmpdir(), 'av-test-'));
  const socketPath = join(directory, 'clamd.sock');
  const token = 'test-token-for-local-scanner-only';
  const metrics: Metric[] = [];
  const server = createScannerServer({
    host: '127.0.0.1',
    port: 0,
    token,
    socketPath,
    scanTimeoutMs,
    probeTimeoutMs: 100,
    signatureMaxAgeMs: 48 * 60 * 60 * 1000,
    production: false,
  }, metric => metrics.push(metric));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await rm(directory, { recursive: true, force: true });
  });

  const address = server.address();
  assert(address && typeof address !== 'string');
  const scanUrl = `http://127.0.0.1:${address.port}/scan`;
  const authorization = `Bearer ${token}`;
  return {
    server,
    socketPath,
    metrics,
    ready: () => fetch(`http://127.0.0.1:${address.port}/health/ready`, {
      headers: { Authorization: authorization },
    }),
    scan: (contentType = 'application/octet-stream', headers: Record<string, string> = {}) => fetch(scanUrl, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': contentType, ...headers },
      body: scanBody,
    }),
    async scanPartial() {
      const req = request(scanUrl, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/octet-stream',
          'Content-Length': scanBody.length + 1,
        },
        signal: AbortSignal.timeout(3000),
      });
      try {
        const response = once(req, 'response');
        req.write(scanBody);
        const [incoming] = await response;
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) {
          chunks.push(chunk);
        }
        return new Response(Buffer.concat(chunks), { status: incoming.statusCode });
      } finally {
        req.destroy();
      }
    },
  };
}

async function startDaemon(socketPath: string, reply: (received: Buffer, socket: Socket) => string | undefined) {
  const server = createServer(socket => {
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const response = reply(received, socket);
      if (response !== undefined) {
        socket.off('data', onData);
        socket.end(response);
      }
    };
    socket.on('data', onData);
  });
  server.listen(socketPath);
  await once(server, 'listening');
  return server;
}

function engineReply(received: Buffer): string | undefined {
  const command = received.toString('ascii');
  if (command === 'zPING\0') {
    return 'PONG\0';
  }
  if (command === 'zVERSION\0') {
    return engineVersionReply;
  }
}

async function expectFailure(response: Response, status: number, code: string, retryable: boolean, sha256: string | null = null) {
  const body = await response.json();
  assert.equal(response.status, status);
  assert.equal(body.verdict, 'error');
  assert.equal(body.errorCode, code);
  assert.equal(body.retryable, retryable);
  assert.equal(body.sha256, sha256);
}

test('readiness and scan report retryable unavailability for missing and refused Unix sockets', async t => {
  const { ready, scan, socketPath } = await startScanner(t);
  await expectFailure(await ready(), 503, 'CLAMD_UNAVAILABLE', true);
  await expectFailure(await scan(), 503, 'CLAMD_UNAVAILABLE', true);

  const daemon = await startDaemon(socketPath, engineReply);

  // Leave the socket inode behind, as a daemon exit can, to exercise ECONNREFUSED.
  const movedPath = `${socketPath}.old`;
  try {
    const readyResponse = await ready();
    assert.equal(readyResponse.status, 200);
    assert.equal((await readyResponse.json()).status, 'ready');
    await rename(socketPath, movedPath);
  } finally {
    await once(daemon.close(), 'close');
  }
  await rename(movedPath, socketPath);
  await expectFailure(await ready(), 503, 'CLAMD_UNAVAILABLE', true);
  await expectFailure(await scan(), 503, 'CLAMD_UNAVAILABLE', true);
  await expectFailure(await scan('text/plain'), 415, 'UNSUPPORTED_MEDIA_TYPE', false);

  await unlink(socketPath);
  const restartedDaemon = await startDaemon(socketPath, engineReply);
  t.after(() => once(restartedDaemon.close(), 'close'));
  const recoveredResponse = await ready();
  assert.equal(recoveredResponse.status, 200);
  assert.equal((await recoveredResponse.json()).status, 'ready');
});

test('a malformed clamd reply remains a non-retryable protocol error', async t => {
  const { ready, scan, socketPath } = await startScanner(t);
  const daemon = await startDaemon(socketPath, () => 'PONG');
  t.after(() => once(daemon.close(), 'close'));
  await expectFailure(await ready(), 503, 'CLAMD_PROTOCOL', false);
  await expectFailure(await scan(), 503, 'CLAMD_PROTOCOL', false);
});

test('readiness probe timeouts and scan timeouts retain their respective error codes', async t => {
  const { ready, scan, socketPath } = await startScanner(t);
  const daemon = await startDaemon(socketPath, () => undefined);
  t.after(() => once(daemon.close(), 'close'));
  await expectFailure(await ready(), 503, 'CLAMD_UNAVAILABLE', true);
  await expectFailure(await scan(), 504, 'SCAN_TIMEOUT', true);
});

test('closing active HTTP connections also closes the clamd scan socket', { timeout: 3000 }, async t => {
  const { server, scan, socketPath } = await startScanner(t, 20_000);
  const submitted = Promise.withResolvers<{ closed: Promise<unknown> }>();
  let activeSocket: Socket | undefined;
  const daemon = await startDaemon(socketPath, (received, socket) => {
    if (received.equals(streamWithTerminator)) {
      activeSocket = socket;
      submitted.resolve({ closed: once(socket, 'close', { signal: AbortSignal.timeout(2000) }) });
    }
    return engineReply(received);
  });
  t.after(() => {
    activeSocket?.destroy();
    return once(daemon.close(), 'close');
  });

  const rejected = assert.rejects(scan());
  const { closed } = await submitted.promise;
  const shutdown = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await Promise.all([closed, shutdown, rejected]);
});

for (const { name, reply, status, code, retryable } of [
  { name: 'zero-byte EOF', reply: '', status: 503, code: 'CLAMD_UNAVAILABLE', retryable: true },
  { name: 'early OK', reply: 'stream: OK\0', status: 503, code: 'CLAMD_PROTOCOL', retryable: false },
  { name: 'timeout', reply: undefined, status: 504, code: 'SCAN_TIMEOUT', retryable: true },
]) {
  test(`${name} during an incomplete upload has no hash or cooldown`, async t => {
    const { scanPartial, socketPath } = await startScanner(t);
    const daemon = await startDaemon(socketPath, received => received.equals(streamChunk) ? reply : engineReply(received));
    t.after(() => once(daemon.close(), 'close'));
    await expectFailure(await scanPartial(), status, code, retryable);
    await expectFailure(await scanPartial(), status, code, retryable);
  });
}

test('a signature reload during a complete scan never certifies it as clean', async t => {
  const { scan, socketPath } = await startScanner(t);
  let version = '12345';
  const daemon = await startDaemon(socketPath, received => {
    if (received.equals(streamWithTerminator)) {
      version = '12346';
      return 'stream: OK\0';
    }
    return engineReply(received)?.replace('/12345/', `/${version}/`);
  });
  t.after(() => once(daemon.close(), 'close'));
  const sha256 = createHash('sha256').update(scanBody).digest('hex');
  await expectFailure(await scan(), 503, 'ENGINE_CHANGED', true, sha256);

  const recovered = await scan();
  assert.equal(recovered.status, 200);
  const result = await recovered.json();
  assert.equal(result.verdict, 'clean');
  assert.equal(result.sha256, sha256);
  assert.equal(result.signatureVersion, '12346');
});

test('scan metrics include only validated metadata from authenticated requests', async t => {
  const { scan, socketPath, metrics } = await startScanner(t);
  const fileName = 'Bilan été 🧪.xml';
  const correlationId = '01abc2345';
  const headers = {
    'X-Scan-Filename': Buffer.from(fileName).toString('base64url'),
    'X-Correlation-Id': correlationId,
  };
  await expectFailure(await scan(undefined, { ...headers, Authorization: 'Bearer invalid' }), 401, 'UNAUTHORIZED', false);
  assert.deepEqual(metrics, []);

  await expectFailure(await scan(undefined, {
    'X-Scan-Filename': Buffer.from('fake\nlog.xml').toString('base64url'),
    'X-Correlation-Id': 'invalid, duplicate',
  }), 503, 'CLAMD_UNAVAILABLE', true);
  assert.deepEqual(Object.keys(metrics[0]!).sort(), ['durationMs', 'errorCode', 'event', 'verdict']);

  const daemon = await startDaemon(socketPath, received =>
    received.equals(streamWithTerminator) ? 'stream: OK\0' : engineReply(received));
  t.after(() => once(daemon.close(), 'close'));
  const response = await scan(undefined, headers);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).verdict, 'clean');
  assert.deepEqual(metrics[1], { event: 'scan', verdict: 'clean', durationMs: metrics[1]!.durationMs,
    fileName, correlationId });
});

for (const { name, reply, status, code, retryable } of [
  { name: 'zero-byte EOF', reply: '', status: 503, code: 'CLAMD_UNAVAILABLE', retryable: true },
  { name: 'partial reply', reply: 'stream: OK', status: 503, code: 'CLAMD_PROTOCOL', retryable: false },
  { name: 'multiple frames', reply: 'stream: OK\0stream: OK\0', status: 503, code: 'CLAMD_PROTOCOL', retryable: false },
  { name: 'timeout', reply: undefined, status: 504, code: 'SCAN_TIMEOUT', retryable: true },
]) {
  test(`${name} after submission preserves the error classification and cooldown`, async t => {
    const { ready, scan, socketPath, metrics } = await startScanner(t);
    const daemon = await startDaemon(socketPath, received =>
      received.equals(streamWithTerminator) ? reply : engineReply(received));
    t.after(() => once(daemon.close(), 'close'));
    const sha256 = createHash('sha256').update(scanBody).digest('hex');
    await expectFailure(await scan(), status, code, retryable, sha256);
    const busy = await scan(undefined, { 'X-Correlation-Id': 'next-scanner-attempt' });
    assert.equal(busy.headers.get('retry-after'), '1');
    await expectFailure(busy, 503, 'BUSY', true);
    assert.deepEqual(metrics[1], { event: 'scan', verdict: 'error', errorCode: 'BUSY', durationMs: 0,
      correlationId: 'next-scanner-attempt' });
    const readiness = await ready();
    assert.equal(readiness.status, 200);
    assert.equal((await readiness.json()).status, 'ready');
  });
}
