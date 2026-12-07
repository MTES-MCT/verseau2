import { DepotEntity } from './depot.entity';
import type { DepotModel } from './depot.model';
import { canDownloadDepotXml, DepotStatus, type DepotDto } from '@lib/dossier';
import { normalizeAntivirusAnalysis } from './antivirusAnalysis.model';
import { DepotError } from './depotError';

export const mapDepotEntityToDepotDto = (depotModel: DepotModel): DepotDto => {
  const antivirusStatus = normalizeAntivirusAnalysis(depotModel.id, depotModel.antivirusAnalysis).status;
  return {
    id: depotModel.id,
    numeroDepotVerseau1: depotModel.masa?.numeroDepotVerseau1,
    nomOriginalFichier: depotModel.nomOriginalFichier,
    status: depotModel.status,
    antivirusStatus,
    antivirusTechnicalFailure:
      depotModel.status === DepotStatus.REJETE &&
      (depotModel.error === DepotError.ANTIVIRUS_TECHNICAL_FAILURE ||
        depotModel.error === DepotError.ANTIVIRUS_RETRY_EXHAUSTED),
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
