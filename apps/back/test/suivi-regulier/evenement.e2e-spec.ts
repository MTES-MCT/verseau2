import request from 'supertest';
import { getStartOfYearAsUTCDate } from '@lib/shared';
import { setupSuiviRegulierApi } from './setupSuiviRegulierApi';

const DEFAULT_TYPE_EVENEMENT_CODES = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

describe('EvenementController (e2e)', () => {
  const { getServer, mockMasaProvider } = setupSuiviRegulierApi({
    findEvenementSteu: jest.fn(),
    findEvenementScl: jest.fn(),
  });

  describe('GET /suivi-regulier/evenement/steu', () => {
    const currentYear = new Date().getFullYear();

    it('returns 401 when no access token is provided', () => {
      return request(getServer()).get(`/suivi-regulier/evenement/steu?year=${currentYear}`).expect(401);
    });

    it('returns paginated evenement STEU', async () => {
      mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
        { ouvrageDepollutionId: 10, ouvrageDepollutionCode: 'STEU_TEST_001' },
      ]);

      mockMasaProvider.findEvenementSteu.mockResolvedValue({
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            ouvrageDepollutionNom: 'Station test 1',
            typeEvenementCode: 'TYPE_1',
            typeEvenementLibelle: 'Type 1',
            prisEnCompte: true,
            date: `${currentYear}-01-01`,
            finalite: null,
            commentaire: null,
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(`/suivi-regulier/evenement/steu?year=${currentYear}&page=1&pageSize=20`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        page: 1,
        pageSize: 20,
        total: 1,
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            ouvrageDepollutionNom: 'Station test 1',
            typeEvenementCode: 'TYPE_1',
            prisEnCompte: true,
          },
        ],
      });

      expect(mockMasaProvider.findEvenementSteu).toHaveBeenCalledWith({
        ouvrageDepollutionIds: [10],
        startDate: getStartOfYearAsUTCDate(currentYear),
        endDate: getStartOfYearAsUTCDate(currentYear + 1),
        typeEvenementCodes: DEFAULT_TYPE_EVENEMENT_CODES,
        page: 1,
        pageSize: 20,
      });
    });

    it('passes date sorting and returns non pris en compte events', async () => {
      mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
        { ouvrageDepollutionId: 10, ouvrageDepollutionCode: 'STEU_TEST_001' },
      ]);

      mockMasaProvider.findEvenementSteu.mockResolvedValue({
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            ouvrageDepollutionNom: 'Station test 1',
            typeEvenementCode: 'TYPE_3',
            typeEvenementLibelle: 'Type 3',
            prisEnCompte: false,
            date: `${currentYear}-02-01`,
            finalite: 'Diagnostic',
            commentaire: 'Evenement non pris en compte',
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(`/suivi-regulier/evenement/steu?year=${currentYear}&sortBy=date&sortOrder=DESC`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        total: 1,
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            ouvrageDepollutionNom: 'Station test 1',
            typeEvenementCode: 'TYPE_3',
            prisEnCompte: false,
          },
        ],
      });

      expect(mockMasaProvider.findEvenementSteu).toHaveBeenCalledWith({
        ouvrageDepollutionIds: [10],
        startDate: getStartOfYearAsUTCDate(currentYear),
        endDate: getStartOfYearAsUTCDate(currentYear + 1),
        typeEvenementCodes: DEFAULT_TYPE_EVENEMENT_CODES,
        page: 1,
        pageSize: 20,
        sortBy: 'date',
        sortOrder: 'DESC',
      });
    });

    it('passes a selected event type as a single-item array', async () => {
      mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
        { ouvrageDepollutionId: 10, ouvrageDepollutionCode: 'STEU_TEST_001' },
      ]);
      mockMasaProvider.findEvenementSteu.mockResolvedValue({ data: [], total: 0 });

      await request(getServer())
        .get(`/suivi-regulier/evenement/steu?year=${currentYear}&typeEvenementCode=3`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(mockMasaProvider.findEvenementSteu).toHaveBeenCalledWith({
        ouvrageDepollutionIds: [10],
        startDate: getStartOfYearAsUTCDate(currentYear),
        endDate: getStartOfYearAsUTCDate(currentYear + 1),
        typeEvenementCodes: ['3'],
        page: 1,
        pageSize: 20,
      });
    });

    it('returns empty list if user has no authorized STEU', async () => {
      mockMasaProvider.findVSteuSclItvByItvRfa.mockResolvedValue({
        ouvrageDepollutionCodes: ['STEU_OTHER'],
        systemeCollecteCodes: ['SCL_TEST_001'],
      });
      // If user asks for a specific STEU they don't have access to
      const response = await request(getServer())
        .get(`/suivi-regulier/evenement/steu?year=${currentYear}&ouvrageDepollutionCode=STEU_TEST_001`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        data: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });

      expect(mockMasaProvider.findEvenementSteu).not.toHaveBeenCalled();
    });
  });

  describe('GET /suivi-regulier/evenement/scl', () => {
    const currentYear = new Date().getFullYear();

    it('returns 401 when no access token is provided', () => {
      return request(getServer()).get(`/suivi-regulier/evenement/scl?year=${currentYear}`).expect(401);
    });

    it('returns paginated evenement SCL', async () => {
      mockMasaProvider.findSclBatchBySandreCdas.mockResolvedValue([
        { systemeCollecteId: 20, systemeCollecteCode: 'SCL_TEST_001' },
      ]);

      mockMasaProvider.findEvenementScl.mockResolvedValue({
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            ouvrageDepollutionNom: 'Station test 1',
            systemeCollecteCode: 'SCL_TEST_001',
            systemeCollecteNom: 'Systeme collecte 1',
            typeEvenementCode: 'TYPE_2',
            typeEvenementLibelle: 'Type 2',
            prisEnCompte: true,
            date: `${currentYear}-01-01`,
            finalite: null,
            commentaire: null,
            pointMesureNumero: 'PM_1',
            pointMesureLibelle: 'Point mesure 1',
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(`/suivi-regulier/evenement/scl?year=${currentYear}&page=1&pageSize=20`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        page: 1,
        pageSize: 20,
        total: 1,
        data: [
          {
            systemeCollecteCode: 'SCL_TEST_001',
            systemeCollecteNom: 'Systeme collecte 1',
            typeEvenementCode: 'TYPE_2',
            prisEnCompte: true,
          },
        ],
      });

      expect(mockMasaProvider.findEvenementScl).toHaveBeenCalledWith({
        systemeCollecteIds: [20],
        startDate: getStartOfYearAsUTCDate(currentYear),
        endDate: getStartOfYearAsUTCDate(currentYear + 1),
        typeEvenementCodes: DEFAULT_TYPE_EVENEMENT_CODES,
        page: 1,
        pageSize: 20,
      });
    });

    it('returns non pris en compte SCL events', async () => {
      mockMasaProvider.findSclBatchBySandreCdas.mockResolvedValue([
        { systemeCollecteId: 20, systemeCollecteCode: 'SCL_TEST_001' },
      ]);

      mockMasaProvider.findEvenementScl.mockResolvedValue({
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            ouvrageDepollutionNom: 'Station test 1',
            systemeCollecteCode: 'SCL_TEST_001',
            systemeCollecteNom: 'Systeme collecte 1',
            typeEvenementCode: 'TYPE_4',
            typeEvenementLibelle: 'Type 4',
            prisEnCompte: false,
            date: `${currentYear}-03-01`,
            finalite: null,
            commentaire: 'Evenement SCL non pris en compte',
            pointMesureNumero: 'PM_2',
            pointMesureLibelle: 'Point mesure 2',
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(`/suivi-regulier/evenement/scl?year=${currentYear}`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        total: 1,
        data: [
          {
            systemeCollecteCode: 'SCL_TEST_001',
            systemeCollecteNom: 'Systeme collecte 1',
            prisEnCompte: false,
          },
        ],
      });
    });
  });
});
