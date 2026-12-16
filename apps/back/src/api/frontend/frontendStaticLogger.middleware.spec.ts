import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { frontendStaticLogger } from './frontendStaticLogger.middleware';

describe('frontendStaticLogger', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [200, true, 2000, 'warn', 'Slow static request'],
    [200, false, 10, 'warn', 'Static request interrupted'],
    [503, true, 10, 'error', 'Static request failed'],
  ] as const)('logs %s (completed: %s) after %s ms', (statusCode, completed, responseTime, level, message) => {
    const logger = { warn: jest.fn(), error: jest.fn() };
    const req = { method: 'GET', path: '/dashboard', headers: {} } as Request;
    const res = Object.assign(new EventEmitter(), {
      statusCode,
      writableFinished: completed,
      headersSent: completed,
      getHeader: () => (completed ? 'text/html' : undefined),
    });
    jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(100 + responseTime);
    frontendStaticLogger(logger)(req, res as unknown as Response, jest.fn());
    res.emit('close');

    expect(logger[level]).toHaveBeenCalledWith(
      message,
      expect.objectContaining({ completed, responseTime, statusCode: completed ? statusCode : null }),
    );
  });
});
