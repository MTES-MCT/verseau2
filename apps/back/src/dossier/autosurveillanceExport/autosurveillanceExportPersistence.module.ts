import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AutosurveillanceExportEntity } from './autosurveillanceExport.entity';
import { AutosurveillanceExportGateway } from './autosurveillanceExport.gateway';
import { AutosurveillanceExportRepository } from './autosurveillanceExport.repository';

@Module({
  imports: [TypeOrmModule.forFeature([AutosurveillanceExportEntity])],
  providers: [{ provide: AutosurveillanceExportGateway, useClass: AutosurveillanceExportRepository }],
  exports: [AutosurveillanceExportGateway],
})
export class AutosurveillanceExportPersistenceModule {}
