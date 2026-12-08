import { z } from 'zod';
import { OuvrageType } from './mesures.routes';
import type { RouteDefinition } from './route.types';

export const AutosurveillanceExportFlux = z.enum(['brut', 'qualifie']);
export const AutosurveillanceExportStatus = z.enum(['pending', 'ready', 'failed']);
export const MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES = 50;

const ouvrageSchema = z.object({
  typeOuvrage: OuvrageType,
  codeSandre: z.string().trim().min(1).max(16),
});

export const AutosurveillanceExportRequestSchema = z
  .strictObject({
    requestId: z.uuid(),
    libelle: z.string().trim().min(1).max(120),
    typeFlux: AutosurveillanceExportFlux,
    dateDebutPeriode: z.iso.date(),
    dateFinPeriode: z.iso.date(),
    ouvrages: z.array(ouvrageSchema).min(1).max(MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES),
    autosurveillance: z.boolean(),
    rsde: z.boolean(),
  })
  .refine(({ dateDebutPeriode, dateFinPeriode }) => dateDebutPeriode < dateFinPeriode, {
    path: ['dateFinPeriode'],
    message: 'La date de début doit être antérieure à la date de fin.',
  })
  .refine(({ autosurveillance, rsde }) => autosurveillance || rsde, {
    path: ['autosurveillance'],
    message: 'Sélectionnez au moins un type de données.',
  })
  .refine(
    ({ ouvrages }) =>
      new Set(ouvrages.map(({ typeOuvrage, codeSandre }) => `${typeOuvrage}:${codeSandre}`)).size === ouvrages.length,
    {
      path: ['ouvrages'],
      message: 'Un même ouvrage ne peut être sélectionné qu’une fois.',
    },
  );

const exportParams = z.object({ exportId: z.uuid() });

export const submitAutosurveillanceExport = {
  method: 'POST',
  path: '/depot/exports',
  body: AutosurveillanceExportRequestSchema,
  response: exportParams,
} as const satisfies RouteDefinition;

export const getAutosurveillanceExportStatus = {
  method: 'GET',
  path: '/depot/exports/:exportId/status',
  params: exportParams,
  response: exportParams.extend({ status: AutosurveillanceExportStatus }),
} as const satisfies RouteDefinition;

export const downloadAutosurveillanceExport = {
  method: 'GET',
  path: '/depot/exports/:exportId/file',
  params: exportParams,
} as const satisfies RouteDefinition;
