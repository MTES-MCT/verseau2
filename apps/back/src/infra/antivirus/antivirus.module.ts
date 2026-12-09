import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AntivirusGateway, scanFailure } from './antivirus.gateway';
import { isAntivirusBypassed, resolveAntivirusConfig } from './antivirus.config';
import { HttpAntivirusGateway } from './antivirus.http';

export function createAntivirusGateway(config: ConfigService): AntivirusGateway {
  const provider = config.get<string>('ANTIVIRUS_PROVIDER') ?? 'http';
  if (provider !== 'http') {
    throw new Error('ANTIVIRUS_PROVIDER must be http; mock adapters are only available through DI overrides');
  }
  const bypassed = isAntivirusBypassed(config);
  if (
    bypassed ||
    (config.get<string>('NODE_ENV') !== 'production' &&
      !config.get<string>('ANTIVIRUS_URL') &&
      !config.get<string>('ANTIVIRUS_TOKEN'))
  ) {
    // Bypass is persisted by the processor, never disguised as a clean scan.
    const code = bypassed ? 'SCANNER_BYPASSED' : 'SCANNER_NOT_CONFIGURED';
    return {
      scanStream: (stream) => {
        stream.destroy();
        return Promise.resolve(scanFailure(code));
      },
    };
  }
  return new HttpAntivirusGateway(resolveAntivirusConfig(config));
}

@Module({
  imports: [ConfigModule],
  providers: [{ provide: AntivirusGateway, inject: [ConfigService], useFactory: createAntivirusGateway }],
  exports: [AntivirusGateway],
})
export class AntivirusModule {}
