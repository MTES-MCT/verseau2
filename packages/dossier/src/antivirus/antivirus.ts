import { z } from 'zod';

export enum AntivirusStatus {
  PENDING = 'pending',
  CLEAN = 'clean',
  IGNORED = 'ignored',
  LEGACY_UNVERIFIED = 'legacy_unverified',
  INFECTED = 'infected',
  REJECTED = 'rejected',
  ERROR = 'error',
}

export function isAntivirusAccepted(status: AntivirusStatus | null | undefined): boolean {
  return status === AntivirusStatus.CLEAN || status === AntivirusStatus.IGNORED;
}

export function canDownloadDepotXml(status: AntivirusStatus | null | undefined): boolean {
  return isAntivirusAccepted(status) || status === AntivirusStatus.LEGACY_UNVERIFIED;
}

export const antivirusScanResponseSchema = z.object({ verdict: z.enum(['clean', 'rejected', 'error']) });
export type AntivirusScanResponse = z.infer<typeof antivirusScanResponseSchema>;
