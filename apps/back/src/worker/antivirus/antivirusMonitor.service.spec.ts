import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as Sentry from '@sentry/nestjs';
import { AntivirusGateway, type AntivirusReadiness } from '@infra/antivirus/antivirus.gateway';
import { loggerProviderMock, loggerValueMock } from '@shared/logger/logger.mock';
import { AntivirusMonitorService } from './antivirusMonitor.service';

jest.mock('@sentry/nestjs', () => ({ captureMessage: jest.fn() }));

describe('AntivirusMonitorService', () => {
  const ready: AntivirusReadiness = {
    status: 'ready',
    engineVersion: '1.4.3',
    signatureVersion: '27500',
    signatureUpdatedAt: '2026-12-14T08:00:00Z',
  };
  const getReadiness = jest.fn<Promise<AntivirusReadiness | null>, [AbortSignal]>();
  const gateway: AntivirusGateway = { scanStream: jest.fn(), getReadiness };
  let monitor: AntivirusMonitorService;

  async function start(container = 'worker-1', antivirus = gateway) {
    const module = await Test.createTestingModule({
      providers: [
        AntivirusMonitorService,
        loggerProviderMock,
        { provide: ConfigService, useValue: new ConfigService({ CONTAINER: container }) },
        { provide: AntivirusGateway, useValue: antivirus },
      ],
    }).compile();
    monitor = module.get(AntivirusMonitorService);
    await module.init();
  }

  beforeEach(() => {
    jest.useFakeTimers();
    getReadiness.mockResolvedValue(ready);
  });

  afterEach(() => {
    monitor.onModuleDestroy();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('probes immediately, then every five minutes until shutdown', async () => {
    await start('background-worker-1');
    await jest.advanceTimersByTimeAsync(299_999);
    expect(getReadiness).toHaveBeenCalledTimes(1);
    expect(loggerValueMock.log).toHaveBeenCalledWith('Antivirus ready', ready);
    await jest.advanceTimersByTimeAsync(1);
    expect(getReadiness).toHaveBeenCalledTimes(2);
    expect(loggerValueMock.log).toHaveBeenCalledTimes(1);
    monitor.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(300_000);
    expect(getReadiness).toHaveBeenCalledTimes(2);
  });

  it('does not block startup and cancels an outstanding request on shutdown', async () => {
    getReadiness.mockImplementationOnce(
      (signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve(null));
        }),
    );
    await start();
    const [signal] = getReadiness.mock.calls[0];
    expect(signal.aborted).toBe(false);
    monitor.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(0);
    expect(signal.aborted).toBe(true);
    expect(loggerValueMock.warn).not.toHaveBeenCalled();
  });

  it.each(['worker-2', 'background-worker-10'])('only probes at startup on %s', async (container) => {
    await start(container);
    await jest.advanceTimersByTimeAsync(600_000);
    expect(getReadiness).toHaveBeenCalledTimes(1);
  });

  it('skips bypassed scanners', async () => {
    await start('worker-1', { scanStream: jest.fn() });
    await jest.advanceTimersByTimeAsync(900_000);
    expect(loggerValueMock.warn).not.toHaveBeenCalled();
    expect(loggerValueMock.log).not.toHaveBeenCalled();
  });

  it('alerts once per outage, suppresses transport details and resets on recovery', async () => {
    getReadiness.mockRejectedValueOnce(new Error('secret')).mockResolvedValue(null);
    await start();
    await jest.advanceTimersByTimeAsync(300_000);
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
    expect(JSON.stringify(loggerValueMock.warn.mock.calls)).not.toContain('secret');
    await jest.advanceTimersByTimeAsync(600_000);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    getReadiness.mockResolvedValueOnce(ready);
    await jest.advanceTimersByTimeAsync(300_000);
    expect(loggerValueMock.log).toHaveBeenCalledWith('Antivirus recovered', { consecutiveFailures: 4 });
    await jest.advanceTimersByTimeAsync(900_000);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(2);
  });
});
