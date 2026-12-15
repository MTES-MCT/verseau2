import { ConfigService } from '@nestjs/config';
import { LoggerService } from '@shared/logger/logger.service';
import { AntivirusGateway } from './antivirus.gateway';
import { resolveAntivirusConfig, resolveAntivirusMode } from './antivirus.config';
import { HttpAntivirusGateway } from './antivirus.http';
import { MockAntivirusGateway } from './antivirus.mock';

export function createAntivirusGateway(config: ConfigService, logger: LoggerService): AntivirusGateway {
  const mode = resolveAntivirusMode(config);
  if (mode === 'mock') {
    logger.warn('ANTIVIRUS_PROVIDER=mock: files are marked clean without a virus scan', 'AntivirusFactory');
    return new MockAntivirusGateway();
  }
  if (mode === 'bypass' || mode === 'unconfigured') {
    if (mode === 'bypass') {
      logger.warn('ANTIVIRUS_BYPASS=true: scans are skipped and recorded as ignored', 'AntivirusFactory');
    }
    // Bypass is persisted by the processor, never disguised as a clean scan.
    return {
      scanStream: (stream) => {
        stream.destroy();
        return Promise.resolve({ verdict: 'error', retryable: false });
      },
    };
  }
  return new HttpAntivirusGateway(resolveAntivirusConfig(config));
}

export const antivirusFactory = {
  provide: AntivirusGateway,
  inject: [ConfigService, LoggerService],
  useFactory: createAntivirusGateway,
};
