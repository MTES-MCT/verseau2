import request from 'supertest';
import { FIRST_TRANSMISSION_YEAR } from '@lib/dossier';
import { setupSuiviRegulierApi } from './setupSuiviRegulierApi';

describe('TransmissionASRetardController (e2e)', () => {
  const { getServer, mockMasaProvider } = setupSuiviRegulierApi({
    findTransmissionASRetardSteu: jest.fn(),
    findTransmissionASRetardScl: jest.fn(),
  });

  beforeEach(() => {
    mockMasaProvider.findTransmissionASRetardSteu.mockResolvedValue({ data: [], total: 0 });
    mockMasaProvider.findTransmissionASRetardScl.mockResolvedValue({ data: [], total: 0 });
    mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
      { ouvrageDepollutionId: 101, ouvrageDepollutionCode: 'STEU_A' },
    ]);
    mockMasaProvider.findSclBatchBySandreCdas.mockResolvedValue([
      { systemeCollecteId: 201, systemeCollecteCode: 'SCL_A' },
    ]);
    mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
      ouvrageDepollutionCodes: ['STEU_A'],
      systemeCollecteCodes: ['SCL_A'],
    });
  });

  it.each([
    ['steu', 'STEU_A'],
    ['scl', 'SCL_A'],
  ])('/suivi-regulier/transmission-as-retard/%s (GET)', async (type, codeSandre) => {
    const res = await request(getServer())
      .get(`/suivi-regulier/transmission-as-retard/${type}`)
      .set('Cookie', ['access_token=valid-token'])
      .query({ year: FIRST_TRANSMISSION_YEAR, page: 1, pageSize: 10, codeSandre })
      .expect(200);

    expect(res.body).toEqual({
      data: [],
      total: 0,
      page: 1,
      pageSize: 10,
    });
  });
});
