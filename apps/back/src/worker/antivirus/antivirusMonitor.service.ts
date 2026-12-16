import { Inject, Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as Sentry from '@sentry/nestjs';
import { AntivirusGateway, type AntivirusReadiness } from '@infra/antivirus/antivirus.gateway';
import { LoggerService } from '@shared/logger/logger.service';

const CHECK_INTERVAL_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 5_000;

@Injectable()
export class AntivirusMonitorService implements OnApplicationBootstrap, OnModuleDestroy {
  private interval?: NodeJS.Timeout;
  private readonly shutdown = new AbortController();
  private failures = 0;

  constructor(
    @Inject(AntivirusGateway) private readonly antivirus: AntivirusGateway,
    private readonly config: ConfigService,
    private readonly logger: LoggerService,
  ) {
    this.logger.setContext(AntivirusMonitorService.name);
  }

  onApplicationBootstrap(): void {
    if (!this.antivirus.getReadiness) {
      return;
    }

    void this.check(true);
    // Provider names containers <process>-<index>. Match replica 1 even if the process is renamed, excluding 10, 11, etc.
    const container = this.config.get<string>('CONTAINER');
    if (!container || container.endsWith('-1')) {
      this.interval = setInterval(() => void this.check(false), CHECK_INTERVAL_MS);
    }
  }

  onModuleDestroy(): void {
    clearInterval(this.interval);
    this.shutdown.abort();
  }

  private async check(startup: boolean): Promise<void> {
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]);
    let ready: AntivirusReadiness | null = null;
    try {
      ready = await this.antivirus.getReadiness!(signal);
    } catch {
      // Transport errors may contain the Authorization header.
    }
    if (this.shutdown.signal.aborted) {
      return;
    }

    if (!ready) {
      this.failures++;
      this.logger.warn('Antivirus readiness check failed', { consecutiveFailures: this.failures });
      if (this.failures === 3) {
        Sentry.captureMessage('Antivirus unavailable after three consecutive readiness checks', 'error');
      }
      return;
    }

    if (this.failures > 0) {
      this.logger.log('Antivirus recovered', { consecutiveFailures: this.failures });
    } else if (startup) {
      this.logger.log('Antivirus ready', ready);
    }
    this.failures = 0;
  }
}
