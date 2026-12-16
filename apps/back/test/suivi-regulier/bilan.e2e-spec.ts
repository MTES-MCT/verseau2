import request from 'supertest';
import { CodeParametre } from '@lib/dossier';
import { setupSuiviRegulierApi } from './setupSuiviRegulierApi';

describe('BilanController (e2e)', () => {
  const { getServer, mockMasaProvider } = setupSuiviRegulierApi({
    findBilanSteu: jest.fn(),
    findBilanScl: jest.fn(),
    findSteuDetail: jest.fn(),
    findSclDetail: jest.fn(),
  });

  describe('GET /suivi-regulier/bilan/steu', () => {
    const currentYear = new Date().getFullYear();

    it('returns 401 when no access token is provided', () => {
      return request(getServer()).get(`/suivi-regulier/bilan/steu?year=${currentYear}`).expect(401);
    });

    it('returns paginated bilan STEU', async () => {
      mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
        { ouvrageDepollutionId: 10, ouvrageDepollutionCode: 'STEU_TEST_001' },
      ]);

      mockMasaProvider.findBilanSteu.mockResolvedValue({
        data: [
          {
            steuCdn: 10,
            ouvrageDepollutionCode: 'STEU_TEST_001',
            bilanEcarteParSpe: true,
            date: `${currentYear}-01-01`,
            parametreNom: 'DBO5',
            hcnf: 'Non',
            evt: 'Non',
            finalite: 'Autosurveillance',
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(`/suivi-regulier/bilan/steu?year=${currentYear}&parametreCode=${CodeParametre.DBO5}&page=1&pageSize=20`)
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        page: 1,
        pageSize: 20,
        total: 1,
        data: [
          {
            ouvrageDepollutionCode: 'STEU_TEST_001',
            bilanEcarteParSpe: true,
            parametreNom: 'DBO5',
          },
        ],
      });

      expect(mockMasaProvider.findBilanSteu).toHaveBeenCalledWith({
        ouvrageDepollutionIds: [10],
        startDate: new Date(`${currentYear}-01-01T00:00:00+01:00`),
        endDate: new Date(`${currentYear + 1}-01-01T00:00:00+01:00`),
        parametreCodes: [CodeParametre.DBO5].map(String),
        page: 1,
        pageSize: 20,
      });
    });
  });

  describe('GET /suivi-regulier/bilan/steu/export', () => {
    it('returns a csv file with headers', async () => {
      const currentYear = new Date().getFullYear();
      mockMasaProvider.findSteuBatchBySandreCdas.mockResolvedValue([
        { ouvrageDepollutionId: 10, ouvrageDepollutionCode: 'STEU_TEST_001' },
      ]);
      mockMasaProvider.findBilanSteu.mockResolvedValue({
        data: [
          {
            steuCdn: 10,
            ouvrageDepollutionCode: 'STEU_TEST_001',
            bilanEcarteParSpe: true,
            date: `${currentYear}-01-01`,
            parametreNom: 'DBO5',
            hcnf: 'Non',
            evt: 'Non',
            finalite: 'Autosurveillance',
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(
          `/suivi-regulier/bilan/steu/export?year=${currentYear}&parametreCode=${CodeParametre.DBO5}&page=1&pageSize=20`,
        )
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.headers['content-type']).toContain('text/csv');
      expect(response.headers['content-disposition']).toContain(`bilan-steu-${currentYear}.csv`);
      expect(response.text).toContain('Bilan écarté par le SPE (A)');
      expect(response.text).toContain('DBO5');
    });
  });

  describe('GET /referentiel/steu/:ouvrageDepollutionCode/detail', () => {
    it('returns detail bilan STEU', async () => {
      mockMasaProvider.findSteuDetail.mockResolvedValue({
        ouvrageDepollutionCode: 'STEU_TEST_001',
        dateMiseEnService: '2000-01-01',
        intervenants: [
          { role: 'exploitant', intervenantNom: 'Exploitant test', intervenantSiret: '12345678901234' },
          { role: 'maitre_ouvrage', intervenantNom: 'MOA test', intervenantSiret: '43210987654321' },
        ],
      });

      const response = await request(getServer())
        .get('/referentiel/steu/STEU_TEST_001/detail')
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        ouvrageDepollutionCode: 'STEU_TEST_001',
        dateMiseEnService: '2000-01-01',
        exploitants: [{ intervenantNom: 'Exploitant test', intervenantSiret: '12345678901234' }],
        maitresOuvrage: [{ intervenantNom: 'MOA test', intervenantSiret: '43210987654321' }],
      });
    });
  });

  describe('GET /suivi-regulier/bilan/scl', () => {
    const currentYear = new Date().getFullYear();

    it('returns 401 when no access token is provided', () => {
      return request(getServer()).get(`/suivi-regulier/bilan/scl?year=${currentYear}`).expect(401);
    });

    it('returns paginated bilan SCL', async () => {
      mockMasaProvider.findSclBatchBySandreCdas.mockResolvedValue([
        { systemeCollecteId: 20, systemeCollecteCode: 'SCL_TEST_001' },
      ]);

      mockMasaProvider.findBilanScl.mockResolvedValue({
        data: [
          {
            sclCdn: 20,
            systemeCollecteCode: 'SCL_TEST_001',
            systemeCollecteNom: 'Systeme collecte 1',
            pointMesureId: 1,
            pointMesureNumero: 'PM_1',
            pointMesureLibelle: 'Point mesure 1',
            date: `${currentYear}-01-01`,
            volumeDeverse: 100,
            tempsDeversement: 2,
            statut: 'TP',
          },
        ],
        total: 1,
      });

      const response = await request(getServer())
        .get(`/suivi-regulier/bilan/scl?year=${currentYear}&page=1&pageSize=20`)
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
            pointMesureNumero: 'PM_1',
            statut: 'TP',
          },
        ],
      });

      expect(mockMasaProvider.findBilanScl).toHaveBeenCalledWith({
        systemeCollecteIds: [20],
        startDate: new Date(`${currentYear}-01-01T00:00:00+01:00`),
        endDate: new Date(`${currentYear + 1}-01-01T00:00:00+01:00`),
        page: 1,
        pageSize: 20,
      });
    });
  });

  describe('GET /referentiel/scl/:systemeCollecteCode/detail', () => {
    it('returns detail bilan SCL', async () => {
      mockMasaProvider.findSclDetail.mockResolvedValue({
        systemeCollecteCode: 'SCL_TEST_001',
        intervenants: [
          { role: 'exploitant', intervenantNom: 'Exploitant test', intervenantSiret: '12345678901234' },
          { role: 'maitre_ouvrage', intervenantNom: 'MOA test', intervenantSiret: '43210987654321' },
        ],
      });

      const response = await request(getServer())
        .get('/referentiel/scl/SCL_TEST_001/detail')
        .set('Cookie', ['access_token=token'])
        .expect(200);

      expect(response.body).toMatchObject({
        systemeCollecteCode: 'SCL_TEST_001',
        exploitants: [{ intervenantNom: 'Exploitant test', intervenantSiret: '12345678901234' }],
        maitresOuvrage: [{ intervenantNom: 'MOA test', intervenantSiret: '43210987654321' }],
      });
    });
  });
});
