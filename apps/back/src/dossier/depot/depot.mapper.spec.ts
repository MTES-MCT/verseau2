import { DepotDtoSchema, DepotStatus } from '@lib/dossier';
import { mapDepotEntityToDepotDto } from './depot.mapper';
import type { DepotModel } from './depot.model';
import { DepotError } from './depotError';

describe('mapDepotEntityToDepotDto', () => {
  const depot: DepotModel = {
    id: 'dep_test',
    nomOriginalFichier: 'bilan.xml',
    tailleFichier: 100,
    type: 'application/xml',
    status: DepotStatus.REJETE,
    createdAt: new Date('2026-08-06T10:52:00Z'),
    updatedAt: new Date('2026-08-06T10:52:00Z'),
  };

  it.each([
    [DepotError.ANTIVIRUS_TECHNICAL_FAILURE, true],
    [DepotError.ANTIVIRUS_RETRY_EXHAUSTED, true],
    [DepotError.ANTIVIRUS_INFECTED, false],
    [DepotError.UPLOAD_FAILED, false],
    [undefined, false],
  ])('exposes a technical antivirus rejection for %s: %s', (error, expected) => {
    const dto = mapDepotEntityToDepotDto({ ...depot, error });

    expect(DepotDtoSchema.parse(dto).antivirusTechnicalFailure).toBe(expected);
  });
});
