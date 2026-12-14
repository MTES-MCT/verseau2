/* eslint-disable @typescript-eslint/unbound-method */
import { createServer, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';
import { createMock } from '@golevelup/ts-jest';
import { AxiosError, type AxiosInstance, type AxiosResponse } from 'axios';
import { LoggerService } from '@shared/logger/logger.service';
import { HttpAntivirusGateway } from './antivirus.http';

describe('HttpAntivirusGateway', () => {
  const token = 'token-sentinel-never-log-1234567890';
  const buffer = Buffer.from('<xml>content-sentinel filename-sentinel.xml</xml>');
  const clean = { verdict: 'clean' };
  const config = { url: 'http://antivirus.internal:3011/scan', token, timeoutMs: 150_000 };
  let client: ReturnType<typeof createMock<AxiosInstance>>;
  let gateway: HttpAntivirusGateway;

  beforeEach(() => {
    client = createMock<AxiosInstance>();
    gateway = new HttpAntivirusGateway(config, client);
  });

  function respond(data: unknown, status = 200) {
    const response = createMock<AxiosResponse<unknown>>({ status, headers: { 'content-type': 'application/json' } });
    response.data = data;
    client.post.mockImplementation(async (_url, stream: Readable) => {
      for await (const _chunk of stream) {
        /* drain */
      }
      return response;
    });
  }

  const scan = () => gateway.scanStream(Readable.from([buffer]), buffer.length);

  const ready = {
    status: 'ready',
    engineVersion: '1.4.3',
    signatureVersion: '27500',
    signatureUpdatedAt: '2026-12-14T08:00:00Z',
  };
  it.each([
    [200, { ...ready, token: 'unexpected' }, ready],
    [503, ready, null],
    [200, { status: 'live' }, null],
    [200, null, null],
  ] as const)('checks authenticated readiness for HTTP %i with %j', async (status, data, expected) => {
    client.get.mockResolvedValue({ status, data });
    const signal = new AbortController().signal;
    await expect(gateway.getReadiness(signal)).resolves.toEqual(expected);
    expect(client.get).toHaveBeenCalledWith(
      'http://antivirus.internal:3011/health/ready',
      expect.objectContaining({
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        maxRedirects: 0,
        proxy: false,
        signal,
      }),
    );
  });

  it.each(['clean', 'rejected'] as const)('accepts a verified complete %s verdict', async (verdict) => {
    const result = { verdict };
    respond(result);
    await expect(scan()).resolves.toEqual(result);
    expect(client.post).toHaveBeenCalledWith(
      config.url,
      expect.anything(),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(buffer.length),
        }) as unknown,
        maxRedirects: 0,
        proxy: false,
        maxContentLength: 16384,
        signal: expect.any(AbortSignal) as unknown,
      }),
    );
  });

  it.each([null, {}, { verdict: 'unknown' }, { verdict: 'ignored' }, { verdict: 'error' }])(
    'fails closed for invalid success %j',
    async (body) => {
      respond(body);
      await expect(scan()).resolves.toEqual({ verdict: 'error', retryable: false });
    },
  );

  it('rejects non-JSON content types even when the body looks valid', async () => {
    client.post.mockResolvedValue(
      createMock<AxiosResponse>({ status: 200, data: clean, headers: { 'content-type': 'text/html' } }),
    );
    await expect(scan()).resolves.toMatchObject({ verdict: 'error', retryable: false });
  });

  it('maps HTTP 413 to a permanent file rejection', async () => {
    respond({ verdict: 'rejected' }, 413);
    await expect(scan()).resolves.toEqual({ verdict: 'rejected' });
  });

  it.each([400, 415, 500])('maps HTTP %s to deterministic protocol/validation error', async (status) => {
    respond({}, status);
    await expect(scan()).resolves.toMatchObject({ verdict: 'error', retryable: false });
  });

  it.each([301, 302, 401, 403, 404])('never follows redirects or treats HTTP %s as clean', async (status) => {
    respond(clean, status);
    await expect(scan()).resolves.toMatchObject({ verdict: 'error', retryable: false });
  });

  it.each([408, 429, 502, 503, 504])('retries bounded transport availability failures HTTP %s', async (status) => {
    respond({}, status);
    await expect(scan()).resolves.toMatchObject({ verdict: 'error', retryable: true });
  });

  it.each(['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'])(
    'maps %s to a sanitized transient error',
    async (code) => {
      client.post.mockRejectedValue(new AxiosError('sensitive raw request', code));
      await expect(scan()).resolves.toMatchObject({ verdict: 'error', retryable: true });
    },
  );

  it('rejects arbitrary upstream error text and never logs body/token/filename or an HTTP cause', async () => {
    const log = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const raw = `${token} ${buffer.toString()} filename-sentinel.xml`;
    for (const response of [
      { status: 200, data: raw },
      { status: 503, data: { verdict: 'error', errorCode: raw, retryable: true } },
    ]) {
      respond(response.data, response.status);
      const error = await scan();
      expect(error).toMatchObject({ verdict: 'error' });
      const logger = new LoggerService('AntivirusSentinel');
      logger.error('Job processing failed', { error });
      expect(inspect(error)).not.toMatch(/token-sentinel|content-sentinel|filename-sentinel/);
      expect(error).not.toHaveProperty('cause');
    }
    const response = createMock<AxiosResponse<unknown>>();
    response.data = raw;
    client.post.mockRejectedValue(new AxiosError(raw, 'ECONNRESET', undefined, { body: raw }, response));
    const transportError = await scan();
    expect(transportError).toMatchObject({ verdict: 'error', retryable: true });
    new LoggerService('AntivirusSentinel').error('Job processing failed', { error: transportError });
    expect(inspect(transportError)).not.toMatch(/token-sentinel|content-sentinel|filename-sentinel/);
    expect(log.mock.calls.flat().join('')).not.toMatch(/token-sentinel|content-sentinel|filename-sentinel/);
    log.mockRestore();
  });

  it('streams every byte through a real HTTP request with log metadata in headers', async () => {
    const large = Buffer.alloc(200_000, 65);
    const logMetadata = { fileName: 'Bilan été.xml', correlationId: '01abc2345' };
    let server: Server | undefined;
    try {
      server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          const bytes = Buffer.concat(chunks);
          expect(bytes).toEqual(large);
          expect(request.url).toBe('/scan');
          expect(request.headers.authorization).toBe(`Bearer ${token}`);
          expect(request.headers['content-type']).toBe('application/octet-stream');
          expect(request.headers['content-length']).toBe(String(large.length));
          expect(request.headers['content-disposition']).toBeUndefined();
          expect(request.headers['x-correlation-id']).toBe(logMetadata.correlationId);
          expect(request.headers['x-scan-filename']).toBe(Buffer.from(logMetadata.fileName).toString('base64url'));
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify(clean));
        });
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected TCP test listener');
      }
      const httpGateway = new HttpAntivirusGateway({ ...config, url: `http://127.0.0.1:${address.port}/scan` });
      await expect(
        httpGateway.scanStream(Readable.from([large]), large.length, undefined, logMetadata),
      ).resolves.toMatchObject({ verdict: 'clean' });
    } finally {
      await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
