import { act, fireEvent, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { CURRENT_EVENEMENT_YEAR } from '@lib/dossier';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQueryClient } from '../../../test.helper';
import { useEvenementScl, useEvenementSteu, useEvenementTypes } from '../../../hooks/useEvenement';
import { useAsyncOuvragesSearch } from '../../../hooks/useAsyncOuvragesSearch';
import { useAsyncSystemesCollecteSearch } from '../../../hooks/useAsyncSystemesCollecteSearch';
import { usePointsMesure } from '../../../hooks/usePointsMesure';
import { EvenementDashboard } from './EvenementDashboard';
import * as evenementApi from '../../../api/evenement';

vi.mock('../../../hooks/useEvenement', () => ({
  useEvenementSteu: vi.fn(),
  useEvenementScl: vi.fn(),
  useEvenementTypes: vi.fn(),
}));

vi.mock('../../../hooks/useAsyncOuvragesSearch', () => ({
  useAsyncOuvragesSearch: vi.fn(),
}));

vi.mock('../../../hooks/useAsyncSystemesCollecteSearch', () => ({
  useAsyncSystemesCollecteSearch: vi.fn(),
}));

vi.mock('../../../hooks/usePointsMesure', () => ({
  usePointsMesure: vi.fn(),
}));

vi.mock('../../../api/evenement', async () => {
  const actual = await vi.importActual<typeof import('../../../api/evenement')>('../../../api/evenement');
  return {
    ...actual,
    downloadEvenementSteuExport: vi.fn(),
    downloadEvenementSclExport: vi.fn(),
  };
});

const mockUseEvenementSteu = vi.mocked(useEvenementSteu);
const mockUseEvenementScl = vi.mocked(useEvenementScl);
const mockUseEvenementTypes = vi.mocked(useEvenementTypes);
const mockUseAsyncOuvragesSearch = vi.mocked(useAsyncOuvragesSearch);
const mockUseAsyncSystemesCollecteSearch = vi.mocked(useAsyncSystemesCollecteSearch);
const mockUsePointsMesure = vi.mocked(usePointsMesure);
const mockDownloadEvenementSteuExport = vi.mocked(evenementApi.downloadEvenementSteuExport);

const emptyResult = {
  data: { data: [], total: 0, page: 1, pageSize: 10 },
  isLoading: false,
  isFetching: false,
  error: null,
};

function renderDashboard(search: string) {
  const router = createMemoryRouter([{ path: '/', element: <EvenementDashboard /> }], {
    initialEntries: [`/?${search}`],
  });
  renderWithQueryClient(<RouterProvider router={router} />);
  return router;
}

describe('EvenementDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockUseEvenementSteu.mockReturnValue(
      emptyResult as Partial<ReturnType<typeof useEvenementSteu>> as ReturnType<typeof useEvenementSteu>,
    );
    mockUseEvenementScl.mockReturnValue(
      emptyResult as Partial<ReturnType<typeof useEvenementScl>> as ReturnType<typeof useEvenementScl>,
    );
    mockUseEvenementTypes.mockReturnValue({ data: [], isLoading: false } as Partial<
      ReturnType<typeof useEvenementTypes>
    > as ReturnType<typeof useEvenementTypes>);
    mockUseAsyncOuvragesSearch.mockReturnValue({ data: [], isLoading: false } as Partial<
      ReturnType<typeof useAsyncOuvragesSearch>
    > as ReturnType<typeof useAsyncOuvragesSearch>);
    mockUseAsyncSystemesCollecteSearch.mockReturnValue({ data: [], isLoading: false } as Partial<
      ReturnType<typeof useAsyncSystemesCollecteSearch>
    > as ReturnType<typeof useAsyncSystemesCollecteSearch>);
    mockUsePointsMesure.mockReturnValue({ data: [], isLoading: false } as Partial<
      ReturnType<typeof usePointsMesure>
    > as ReturnType<typeof usePointsMesure>);
  });

  it('désactive les filtres à droite tant qu’aucun ouvrage SCL n’est sélectionné', () => {
    renderDashboard('mode=scl');

    expect(screen.getByLabelText(/type d'événement/i)).toBeDisabled();
    expect(screen.getByLabelText(/point de mesures/i)).toBeDisabled();
  });

  it('n’affiche pas les filtres avancés en mode STEU', () => {
    renderDashboard('ouvrageDepollutionCode=STEU001');

    expect(screen.queryByRole('region', { name: /filtres avancés/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/type de point/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/point de mesures/i)).not.toBeInTheDocument();
    expect(mockUsePointsMesure).toHaveBeenCalledWith('steu', null, 'tous');
  });

  it('n’envoie pas pointMesureId dans la requête STEU', () => {
    renderDashboard('ouvrageDepollutionCode=STEU001&pointMesureId=12');

    const lastSteuQuery = mockUseEvenementSteu.mock.calls.at(-1)?.[0];
    expect(lastSteuQuery).toMatchObject({ year: CURRENT_EVENEMENT_YEAR, ouvrageDepollutionCode: 'STEU001' });
    expect(lastSteuQuery).not.toHaveProperty('pointMesureId');
  });

  it('affiche les filtres avancés en mode SCL', () => {
    renderDashboard('mode=scl&systemeCollecteCode=SCL001');

    const advancedFilters = screen.getByRole('region', { name: /filtres avancés/i });

    expect(within(advancedFilters).getByLabelText(/type de point/i)).toBeInTheDocument();
    expect(within(advancedFilters).getByLabelText(/point de mesures/i)).toBeInTheDocument();
  });

  it('affiche des libellés de type de point cohérents avec le filtrage backend', () => {
    renderDashboard('mode=scl&systemeCollecteCode=SCL001');

    const typePointSelect = screen.getByLabelText(/type de point/i);

    expect(within(typePointSelect).getByRole('option', { name: /réglementaire \(a\/m\)/i })).toBeInTheDocument();
    expect(within(typePointSelect).getByRole('option', { name: /logique \(r\/s\)/i })).toBeInTheDocument();
  });

  it('préfixe les options de point de mesure avec la localisation globale', () => {
    mockUsePointsMesure.mockReturnValue({
      data: [
        {
          pointMesureId: 120,
          pointMesureNumero: '120',
          pointMesureLibelle: 'DO entrée station',
          pointMesureLocalisationGlobale: 'A3',
        },
      ],
      isLoading: false,
    } as Partial<ReturnType<typeof usePointsMesure>> as ReturnType<typeof usePointsMesure>);

    const router = renderDashboard('mode=scl&systemeCollecteCode=SCL001&page=2');

    fireEvent.click(screen.getByRole('combobox', { name: /point de mesures/i }));
    fireEvent.click(screen.getByRole('option', { name: /a3 - 120 - do entrée station/i }));
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get('pointMesureId')).toBe('120');
    expect(params.has('page')).toBe(false);
  });

  it('restaure les filtres SCL, réinitialise le point et la page puis suit la navigation', async () => {
    mockUseAsyncSystemesCollecteSearch.mockImplementation(
      (search) =>
        ({
          data: search === 'SCL001' ? [{ systemeCollecteCode: 'SCL001', systemeCollecteNom: 'Réseau Nord' }] : [],
          isLoading: false,
        }) as ReturnType<typeof useAsyncSystemesCollecteSearch>,
    );
    mockUsePointsMesure.mockReturnValue({
      data: [
        {
          pointMesureId: 12,
          pointMesureNumero: '12',
          pointMesureLibelle: 'Entrée',
          pointMesureLocalisationGlobale: 'A3',
        },
      ],
    } as ReturnType<typeof usePointsMesure>);
    const year = CURRENT_EVENEMENT_YEAR - 1;
    const router = renderDashboard(
      `mode=scl&systemeCollecteCode=SCL001&year=${year}&typeEvenementCode=1&typePointMesure=reglementaire` +
        '&pointMesureId=12&sortBy=pointMesureNumero&sortOrder=DESC&page=3&autre=ok&ouvrageDepollutionCode=STEU001',
    );
    const params = () => Object.fromEntries(new URLSearchParams(router.state.location.search));
    const query = {
      year,
      page: 3,
      pageSize: 10,
      systemeCollecteCode: 'SCL001',
      typeEvenementCode: '1',
      pointMesureId: 12,
      sortBy: 'pointMesureNumero',
      sortOrder: 'DESC',
    };
    expect(screen.getByLabelText(/système de collecte/i)).toHaveValue('Réseau Nord');
    expect(screen.getByLabelText(/point de mesures/i)).toHaveValue('A3 - 12 - Entrée');
    expect(mockUsePointsMesure).toHaveBeenLastCalledWith('scl', 'SCL001', 'reglementaire');
    expect(mockUseEvenementScl).toHaveBeenLastCalledWith(query, true);

    fireEvent.change(screen.getByLabelText(/type de point/i), { target: { value: 'logique' } });
    expect(params()).toEqual({
      mode: 'scl',
      systemeCollecteCode: 'SCL001',
      year: String(year),
      typeEvenementCode: '1',
      typePointMesure: 'logique',
      sortBy: 'pointMesureNumero',
      sortOrder: 'DESC',
      autre: 'ok',
    });
    fireEvent.click(screen.getByRole('radio', { name: 'STEU' }));
    expect(params()).toEqual({ year: String(year), autre: 'ok' });

    await act(() => router.navigate(-2));
    expect(mockUseEvenementScl).toHaveBeenLastCalledWith(query, true);
    expect(screen.getByLabelText(/type de point/i)).toHaveValue('reglementaire');
    await act(() => router.navigate(1));
    expect(screen.getByLabelText(/type de point/i)).toHaveValue('logique');
    expect(mockUseEvenementScl.mock.calls.at(-1)?.[0]).not.toHaveProperty('pointMesureId');
  });

  it('ignore les paramètres invalides et conserve les valeurs par défaut', () => {
    renderDashboard(
      'mode=scl&systemeCollecteCode=SCL001&year=1900&page=-1&typePointMesure=x&pointMesureId=1.5&sortBy=x&sortOrder=x',
    );
    expect(screen.getByLabelText(/système de collecte/i)).toHaveValue('SCL001');
    expect(mockUsePointsMesure).toHaveBeenLastCalledWith('scl', 'SCL001', 'tous');
    expect(mockUseEvenementScl).toHaveBeenLastCalledWith(
      { year: CURRENT_EVENEMENT_YEAR, page: 1, pageSize: 10, systemeCollecteCode: 'SCL001' },
      true,
    );
  });

  it('écrit le tri et la page dans l’URL et exporte les événements avec les filtres affichés', async () => {
    mockUseAsyncOuvragesSearch.mockImplementation(
      (search) =>
        ({
          data:
            search === 'STEU001' ? [{ ouvrageDepollutionCode: 'STEU001', ouvrageDepollutionNom: 'Station Nord' }] : [],
          isLoading: false,
        }) as ReturnType<typeof useAsyncOuvragesSearch>,
    );
    mockDownloadEvenementSteuExport.mockResolvedValue({ blob: new Blob(['csv']), filename: 'evenement.csv' });
    mockUseEvenementSteu.mockReturnValue({
      data: {
        data: [
          {
            prisEnCompte: true,
            date: '2024-01-01',
            ouvrageDepollutionCode: 'STEU001',
            ouvrageDepollutionNom: 'Station',
            typeEvenementCode: '1',
            typeEvenementLibelle: 'Alerte',
            finalite: null,
            commentaire: null,
          },
        ],
        total: 21,
        page: 1,
        pageSize: 10,
      },
      isLoading: false,
      isFetching: false,
      error: null,
    } as Partial<ReturnType<typeof useEvenementSteu>> as ReturnType<typeof useEvenementSteu>);

    const router = renderDashboard('ouvrageDepollutionCode=STEU001&page=3&sortBy=pointMesureNumero');
    expect(screen.getByLabelText(/station/i)).toHaveValue('Station Nord');
    expect(mockUseEvenementSteu.mock.calls.at(-1)?.[0]).not.toHaveProperty('sortBy');
    fireEvent.click(screen.getByText('Date'));
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(false);
    fireEvent.click(screen.getByText('2'));
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      year: String(CURRENT_EVENEMENT_YEAR),
      ouvrageDepollutionCode: 'STEU001',
      page: '2',
      sortBy: 'date',
      sortOrder: 'ASC',
    });
    fireEvent.click(screen.getByRole('button', { name: /exporter csv/i }));

    expect(mockDownloadEvenementSteuExport).toHaveBeenCalledWith({
      year: CURRENT_EVENEMENT_YEAR,
      ouvrageDepollutionCode: 'STEU001',
      page: 2,
      pageSize: 10,
      sortBy: 'date',
      sortOrder: 'ASC',
    });
  });
});
