import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { frontendStaticLogger } from '../src/api/frontend/frontendStaticLogger.middleware';

describe('FrontendStaticModule', () => {
  let app: INestApplication<Server>;
  let root: string;
  const logger = { warn: jest.fn(), error: jest.fn() };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'verseau-frontend-'));
    const dist = join(root, 'apps/front/dist');
    await mkdir(join(dist, 'assets'), { recursive: true });
    await writeFile(join(dist, 'index.html'), '<main>SPA</main>');
    await writeFile(join(dist, 'assets/app.js'), 'init();');

    // The module resolves the frontend build directory at import time.
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
    try {
      const { FrontendStaticModule } = jest.requireActual<typeof import('../src/api/frontend/frontend-static.module')>(
        '../src/api/frontend/frontend-static.module',
      );
      app = await NestFactory.create(FrontendStaticModule, { logger: false, abortOnError: false });
    } finally {
      cwd.mockRestore();
    }
    app.use(frontendStaticLogger(logger));
    app.setGlobalPrefix('api');
    await app.init();
  });

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });

  it('serves existing static assets', async () => {
    await request(app.getHttpServer()).get('/assets/app.js?v=1').expect(200, 'init();');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('correlates slow 404s with router logs without logging query parameters', async () => {
    jest.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(2000);
    await request(app.getHttpServer()).get('/robots.txt?token=secret').set('X-Request-ID', 'router-id').expect(404);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Slow static request',
      expect.objectContaining({ path: '/robots.txt', requestId: 'router-id', statusCode: 404, completed: true }),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });

  it.each(['/api', '/api/unknown'])('leaves %s errors to the API logger', async (path) => {
    jest.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(2000);
    await request(app.getHttpServer()).get(path).expect(404);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each(['/', '/controle/123', '/suivi-regulier/bilan?file=data.xml'])('renders the SPA for %s', async (path) => {
    await request(app.getHttpServer()).get(path).expect(200, '<main>SPA</main>');
  });

  it.each(['/robots.txt', '/assets/missing.js?v=1', '/wp-admin.php'])('returns a quiet 404 for %s', async (path) => {
    await request(app.getHttpServer()).get(path).expect(404);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
