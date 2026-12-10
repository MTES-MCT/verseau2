import { BadGatewayException } from '@nestjs/common';
import { z } from 'zod';
import type { ExportForm, ExportStatus } from './autosurveillanceExport.gateway';

const statusResponse = z.object({ exportId: z.uuid(), status: z.string() });

// Codes v_flu_cod pour les flux d'export (type E).
const exportFluxCodes: Record<ExportForm['typeFlux'], number> = {
  brut: 13,
  qualifie: 14,
};

const upstreamStatuses = new Map<string, ExportStatus>([
  ['ACCEPTED', 'pending'],
  ['QUEUED', 'pending'],
  ['PENDING', 'pending'],
  ['PROCESSING', 'pending'],
  ['EN_ATTENTE', 'pending'],
  ['EN_COURS', 'pending'],
  ['EN_COURS_DE_TRAITEMENT', 'pending'],
  ['READY', 'ready'],
  ['COMPLETED', 'ready'],
  ['TERMINE', 'ready'],
  ['DISPONIBLE', 'ready'],
  ['FAILED', 'failed'],
  ['ERROR', 'failed'],
  ['ECHEC', 'failed'],
  ['ERREUR', 'failed'],
]);

export function toVerseauExportPayload(exportId: string, agCdn: number, form: ExportForm) {
  return {
    exportId,
    libelle: form.libelle,
    agCdn,
    typeFlux: exportFluxCodes[form.typeFlux],
    dateDebutPeriode: `${form.dateDebutPeriode}T00:00:00Z`,
    dateFinPeriode: `${form.dateFinPeriode}T23:59:59Z`,
    listeOuvrages: form.ouvrages.map(({ typeOuvrage, codeSandre }) => ({ typeOuvrage, codeSandre })),
    autosurveillance: form.autosurveillance,
    RSDE: form.rsde,
  };
}

export function parseVerseauExportStatus(payload: unknown, exportId: string): ExportStatus {
  const result = statusResponse.safeParse(payload);
  if (!result.success || result.data.exportId.toLowerCase() !== exportId) {
    throw new BadGatewayException('Réponse de suivi invalide du service Verseau.');
  }
  const normalized = result.data.status
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[\s-]+/g, '_')
    .toUpperCase();
  const status = upstreamStatuses.get(normalized);
  if (!status) {
    throw new BadGatewayException('État d’export non reconnu par Verseau2.');
  }
  return status;
}
