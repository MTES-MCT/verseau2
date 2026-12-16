import type { RequestHandler } from 'express';
import type { LoggerService } from '@shared/logger/logger.service';

const SLOW_REQUEST_MS = 2000;

export function frontendStaticLogger(logger: Pick<LoggerService, 'warn' | 'error'>): RequestHandler {
  return (req, res, next) => {
    const path = req.path;
    if (/^\/api(?:\/|$)/i.test(path)) {
      return next();
    }

    const start = performance.now();
    res.once('close', () => {
      const elapsed = performance.now() - start;
      const completed = res.writableFinished;
      if (completed && res.statusCode < 500 && elapsed < SLOW_REQUEST_MS) {
        return;
      }

      const context = {
        method: req.method,
        path,
        requestId: req.headers['x-request-id'],
        statusCode: res.headersSent ? res.statusCode : null,
        contentType: res.getHeader('content-type'),
        responseTime: Math.round(elapsed),
        completed,
      };
      if (res.statusCode >= 500) {
        logger.error('Static request failed', context);
      } else if (!completed) {
        logger.warn('Static request interrupted', context);
      } else {
        logger.warn('Slow static request', context);
      }
    });
    next();
  };
}
