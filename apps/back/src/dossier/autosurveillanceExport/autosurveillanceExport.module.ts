import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MasaModule } from '@masa/masa.module';
import { UserModule } from '@user/user.module';
import { AutosurveillanceExportController } from './autosurveillanceExport.controller';
import { AutosurveillanceExportService } from './autosurveillanceExport.service';
import { AutosurveillanceExportPersistenceModule } from './autosurveillanceExportPersistence.module';

@Module({
  imports: [MasaModule, UserModule, AutosurveillanceExportPersistenceModule],
  controllers: [AutosurveillanceExportController],
  providers: [AutosurveillanceExportService],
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
