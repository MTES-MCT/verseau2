import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggerService } from '@shared/logger/logger.service';
import { antivirusFactory } from './antivirus.factory';
import { AntivirusGateway } from './antivirus.gateway';

@Module({
  imports: [ConfigModule],
  providers: [LoggerService, antivirusFactory],
  exports: [AntivirusGateway],
})
export class AntivirusModule {}
