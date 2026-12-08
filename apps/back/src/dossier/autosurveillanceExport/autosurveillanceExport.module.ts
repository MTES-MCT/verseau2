import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { NextFunction, Request, Response } from 'express';
import { MasaModule } from '@masa/masa.module';
import { UserModule } from '@user/user.module';
import { AutosurveillanceExportController } from './autosurveillanceExport.controller';
import { AutosurveillanceExportEntity } from './autosurveillanceExport.entity';
import { AutosurveillanceExportGateway } from './autosurveillanceExport.gateway';
import { AutosurveillanceExportRepository } from './autosurveillanceExport.repository';
import { AutosurveillanceExportService } from './autosurveillanceExport.service';
import { verseauExportFactory } from './verseauExport.factory';

@Module({
  imports: [MasaModule, UserModule, TypeOrmModule.forFeature([AutosurveillanceExportEntity])],
  controllers: [AutosurveillanceExportController],
  providers: [
    { provide: AutosurveillanceExportGateway, useClass: AutosurveillanceExportRepository },
    AutosurveillanceExportService,
    verseauExportFactory,
  ],
})
export class AutosurveillanceExportModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_req: Request, res: Response, next: NextFunction) => {
        res.set('Cache-Control', 'private, no-store');
        next();
      })
      .forRoutes(AutosurveillanceExportController);
  }
}
