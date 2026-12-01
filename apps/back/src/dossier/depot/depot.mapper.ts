import { DepotEntity } from './depot.entity';
import type { DepotModel } from './depot.model';
import { canDownloadDepotXml, type DepotDto } from '@lib/dossier';
import { normalizeAntivirusAnalysis } from './antivirusAnalysis.model';

export const mapDepotEntityToDepotDto = (depotModel: DepotModel): DepotDto => {
  const antivirusStatus = normalizeAntivirusAnalysis(depotModel.id, depotModel.antivirusAnalysis).status;
  return {
    id: depotModel.id,
    numeroDepotVerseau1: depotModel.masa?.numeroDepotVerseau1,
    nomOriginalFichier: depotModel.nomOriginalFichier,
    status: depotModel.status,
    antivirusStatus,
    xmlDownloadAvailable: Boolean(depotModel.path) && canDownloadDepotXml(antivirusStatus),
    etapeMetier: depotModel.etapeMetier,
    rapportPath: depotModel.rapportPath,
    createdAt: depotModel.createdAt,
    updatedAt: depotModel.updatedAt,
  };
};

export const mapDepotEntityToModel = (depotEntity: DepotEntity): DepotModel => {
  return {
    ...depotEntity,
    antivirusAnalysis: normalizeAntivirusAnalysis(depotEntity.id, depotEntity.antivirusAnalysis),
    etapeMetier: depotEntity.etapeMetier ?? undefined,
  };
};
