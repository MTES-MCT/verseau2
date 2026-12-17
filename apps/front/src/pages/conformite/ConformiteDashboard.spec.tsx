import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { ConformiteProvisoire, CURRENT_CONFORMITE_YEAR } from '@lib/dossier';
import type { ConformiteSclDto, ConformiteSteuDetailDto, ConformiteSteuDto } from '@lib/dossier';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQueryClient } from '../../test.helper';
import { useConformiteScl, useConformiteSteu, useDetailBilanScl, useDetailBilanSteu } from '../../hooks/useConformite';
import { useAsyncOuvragesSearch } from '../../hooks/useAsyncOuvragesSearch';
import { useAsyncSystemesCollecteSearch } from '../../hooks/useAsyncSystemesCollecteSearch';
import ConformiteDashboard from './ConformiteDashboard';
import * as conformiteApi from '../../api/conformite';

vi.mock('../../hooks/useConformite', () => ({
  useConformiteSteu: vi.fn(),
  useConformiteScl: vi.fn(),
  useDetailBilanSteu: vi.fn(),
  useDetailBilanScl: vi.fn(),
}));

vi.mock('../../hooks/useAsyncOuvragesSearch', () => ({
  useAsyncOuvragesSearch: vi.fn(),
}));

vi.mock('../../hooks/useAsyncSystemesCollecteSearch', () => ({
  useAsyncSystemesCollecteSearch: vi.fn(),
}));

vi.mock('../../api/conformite', async () => {
  const actual = await vi.importActual<typeof import('../../api/conformite')>('../../api/conformite');
  return {
    ...actual,
    downloadConformiteSteuExport: vi.fn(),
    downloadConformiteSclExport: vi.fn(),
  };
});

const mockUseConformiteSteu = vi.mocked(useConformiteSteu);
const mockUseConformiteScl = vi.mocked(useConformiteScl);
const mockUseDetailBilanSteu = vi.mocked(useDetailBilanSteu);
const mockUseDetailBilanScl = vi.mocked(useDetailBilanScl);
const mockUseAsyncOuvragesSearch = vi.mocked(useAsyncOuvragesSearch);
const mockUseAsyncSystemesCollecteSearch = vi.mocked(useAsyncSystemesCollecteSearch);
const mockDownloadConformiteSteuExport = vi.mocked(conformiteApi.downloadConformiteSteuExport);

const emptySteuResult = {
  data: { data: [], total: 0, page: 1, pageSize: 20 },
  isLoading: false,
  isFetching: false,
  error: null,
};

const emptySclResult = {
  data: { data: [], total: 0, page: 1, pageSize: 20 },
  isLoading: false,
  isFetching: false,
  error: null,
};

const emptySteuDetailResult = {
  data: undefined,
  isLoading: false,
  isError: false,
  error: null,
};

const emptySclDetailResult = {
  data: undefined,
  isLoading: false,
  isError: false,
  error: null,
};

const makeSteuRow = (overrides: Partial<ConformiteSteuDto> = {}): ConformiteSteuDto => ({
  steuCdn: 101,
  ouvrageDepollutionCode: 'STEU001',
  ouvrageDepollutionNom: 'Station Alpha',
  trancheObligationLibelle: '[ 2 000 ; 10 000 [ EH',
  capaciteNominaleEH: 4500,
  suiviDebutDate: '2024-01-01',
  suiviFinDate: '2024-12-31',
  conformiteLocaleProvisoire: ConformiteProvisoire.NonConforme,
  impactConformite: true,
  suiviRegulierEffectue: true,
  suiviRegulierDate: '2025-01-15',
  ...overrides,
});

const makeSclRow = (overrides: Partial<ConformiteSclDto> = {}): ConformiteSclDto => ({
  sclCdn: 202,
  systemeCollecteCode: 'SCL001',
  systemeCollecteNom: 'Collecteur Beta',
  trancheObligationLibelle: '[ 100 000 ; ... [ EH',
  typeScl: 'Unitaire',
  suiviDebutDate: '2024-01-01',
  suiviFinDate: '2024-12-31',
  conformiteLocaleTempsPluieProvisoire: ConformiteProvisoire.NonConforme,
  impactConformite: true,
  suiviRegulierEffectue: true,
  suiviRegulierDate: '2025-01-15',
  ...overrides,
});

const makeSteuDetail = (overrides: Partial<ConformiteSteuDetailDto> = {}): ConformiteSteuDetailDto => ({
  conformiteLocaleParametresConformesPeriodeNb: 2,
  conformiteLocaleParametresConformesAnneeNb: 4,
  conformiteLocaleParametresNonConformesPeriodeNb: 1,
  conformiteLocaleParametresNonConformesAnneeNb: 2,
  conformiteLocaleRedhibitoiresPeriodeNb: 0,
  conformiteLocaleRedhibitoiresAnneeNb: 1,
  conformiteLocaleParametresConformesPeriodeLb: '2 paramètres',
  conformiteLocaleParametresConformesAnneeLb: '4 paramètres',
  conformiteLocaleParametresNonConformesPeriodeLb: '1 paramètre',
  conformiteLocaleParametresNonConformesAnneeLb: '2 paramètres',
  conformiteLocaleRedhibitoiresPeriodeLb: 'Aucun',
  conformiteLocaleRedhibitoiresAnneeLb: '1 bilan',
  hcnfPeriodeNb: 1,
  hcnfAnneeNb: 3,
  hctsPeriodeNb: 0,
  hctsAnneeNb: 2,
  hcnfPeriodeLb: '1 bilan',
  hcnfAnneeLb: '3 bilans',
  hctsPeriodeLb: 'Aucun',
  hctsAnneeLb: '2 bilans',
  evenementsPeriodeNb: 2,
  evenementsAnneeNb: 5,
  ...overrides,
});

function renderPage(search = '') {
  const router = createMemoryRouter([{ path: '/conformite', element: <ConformiteDashboard /> }], {
    initialEntries: [`/conformite${search}`],
  });
  renderWithQueryClient(<RouterProvider router={router} />);
  return router;
}

async function selectAutocompleteOption(inputLabel: RegExp, optionLabel: RegExp) {
  fireEvent.focus(screen.getByRole('combobox', { name: inputLabel }));

  await waitFor(() => {
    expect(screen.getByRole('option', { name: optionLabel })).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole('option', { name: optionLabel }));
}

async function selectStation() {
  await selectAutocompleteOption(/station/i, /station alpha/i);
}

async function selectSystemeCollecte() {
  await selectAutocompleteOption(/système de collecte/i, /collecteur beta/i);
}

describe('ConformiteDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    Object.defineProperty(window, 'dsfr', {
      configurable: true,
      value: (element: HTMLElement) => ({
        modal: {
          disclose: () => {
            element.setAttribute('open', 'true');
            element.dispatchEvent(new Event('dsfr.disclose'));
          },
          conceal: () => {
            element.removeAttribute('open');
            element.dispatchEvent(new Event('dsfr.conceal'));
          },
        },
      }),
    });

    mockUseConformiteSteu.mockReturnValue(emptySteuResult as unknown as ReturnType<typeof useConformiteSteu>);
    mockUseConformiteScl.mockReturnValue(emptySclResult as unknown as ReturnType<typeof useConformiteScl>);
    mockUseDetailBilanSteu.mockReturnValue(emptySteuDetailResult as unknown as ReturnType<typeof useDetailBilanSteu>);
    mockUseDetailBilanScl.mockReturnValue(emptySclDetailResult as unknown as ReturnType<typeof useDetailBilanScl>);
    mockUseAsyncOuvragesSearch.mockReturnValue({
      data: [{ ouvrageDepollutionCode: 'STEU001', ouvrageDepollutionNom: 'Station Alpha' }],
      isLoading: false,
    } as unknown as ReturnType<typeof useAsyncOuvragesSearch>);
    mockUseAsyncSystemesCollecteSearch.mockReturnValue({
      data: [{ systemeCollecteCode: 'SCL001', systemeCollecteNom: 'Collecteur Beta' }],
      isLoading: false,
    } as unknown as ReturnType<typeof useAsyncSystemesCollecteSearch>);

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(),
      },
    });
  });

  it('restaure un lien SCL et son libellé lors des navigations arrière et avant', async () => {
    mockUseAsyncSystemesCollecteSearch.mockImplementation(
      (search) =>
        ({
          data: search === 'SCL002' ? [{ systemeCollecteCode: 'SCL002', systemeCollecteNom: 'Collecteur Gamma' }] : [],
          isLoading: false,
        }) as ReturnType<typeof useAsyncSystemesCollecteSearch>,
    );
    const router = renderPage(
      `?mode=scl&systemeCollecteCode=SCL002&year=${CURRENT_CONFORMITE_YEAR}&impact=avec&trancheObligationRfa=20` +
        '&sortBy=typeScl&sortOrder=DESC&page=3&source=test',
    );
    expect(screen.getByRole('combobox', { name: /système de collecte/i })).toHaveValue('Collecteur Gamma');
    expect(mockUseConformiteScl).toHaveBeenLastCalledWith(
      {
        systemeCollecteCode: 'SCL002',
        year: CURRENT_CONFORMITE_YEAR,
        impact: 'avec',
        trancheObligationRfa: '20',
        sortBy: 'typeScl',
        sortOrder: 'DESC',
        page: 3,
        pageSize: 20,
      },
      true,
    );

    fireEvent.click(screen.getByRole('radio', { name: 'STEU' }));
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      year: String(CURRENT_CONFORMITE_YEAR),
      impact: 'avec',
      trancheObligationRfa: '20',
      source: 'test',
    });
    expect(mockUseConformiteSteu).toHaveBeenLastCalledWith(expect.anything(), false);
    expect(mockUseConformiteScl).toHaveBeenLastCalledWith(expect.anything(), false);

    await act(() => router.navigate(-1));
    expect(screen.getByRole('combobox', { name: /système de collecte/i })).toHaveValue('Collecteur Gamma');
    expect(mockUseConformiteScl).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 3, sortBy: 'typeScl' }),
      true,
    );
    await act(() => router.navigate(1));
    expect(screen.getByRole('combobox', { name: /station/i })).toHaveValue('');
  });

  it('synchronise la sélection, la pagination, le tri et les filtres avec l’URL', async () => {
    mockUseConformiteSteu.mockReturnValue({
      ...emptySteuResult,
      data: { data: [makeSteuRow()], total: 45, page: 1, pageSize: 20 },
    } as unknown as ReturnType<typeof useConformiteSteu>);
    const router = renderPage('?source=test');
    const params = () => Object.fromEntries(new URLSearchParams(router.state.location.search));
    await selectStation();
    expect(params()).toEqual({
      source: 'test',
      ouvrageDepollutionCode: 'STEU001',
      year: String(CURRENT_CONFORMITE_YEAR - 1),
    });
    fireEvent.click(screen.getByRole('link', { name: '2' }));
    expect(params().page).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: /^nom$/i }));
    expect(params()).toMatchObject({ sortBy: 'ouvrageDepollutionNom', sortOrder: 'ASC' });
    expect(params().page).toBeUndefined();
    fireEvent.click(screen.getByRole('link', { name: '2' }));
    fireEvent.change(screen.getByLabelText(/impact/i), { target: { value: 'sans' } });
    expect(params().page).toBeUndefined();
    fireEvent.change(screen.getByLabelText(/année/i), { target: { value: String(CURRENT_CONFORMITE_YEAR) } });
    expect(params()).toEqual({
      source: 'test',
      ouvrageDepollutionCode: 'STEU001',
      year: String(CURRENT_CONFORMITE_YEAR),
      impact: 'sans',
      sortBy: 'ouvrageDepollutionNom',
      sortOrder: 'ASC',
    });
    fireEvent.click(screen.getByRole('radio', { name: 'SCL' }));
    await selectSystemeCollecte();
    expect(params()).toEqual({
      source: 'test',
      mode: 'scl',
      systemeCollecteCode: 'SCL001',
      year: String(CURRENT_CONFORMITE_YEAR),
      impact: 'sans',
    });
  });

  it('affiche le code STEU sans libellé et désactive la recherche après effacement', () => {
    const router = renderPage('?ouvrageDepollutionCode=STEU002&page=2');
    expect(screen.getByRole('combobox', { name: /station/i })).toHaveValue('STEU002');
    expect(mockUseConformiteSteu).toHaveBeenLastCalledWith(
      expect.objectContaining({ ouvrageDepollutionCode: 'STEU002', page: 2 }),
      true,
    );

    fireEvent.mouseDown(screen.getByRole('button', { name: /effacer la sélection/i }));
    expect(router.state.location.search).toBe(`?year=${CURRENT_CONFORMITE_YEAR - 1}`);
    expect(mockUseConformiteSteu).toHaveBeenLastCalledWith(expect.anything(), false);
  });

  it('ignore les paramètres invalides et le code du mode inactif', () => {
    renderPage(
      '?mode=bad&systemeCollecteCode=SCL001&year=0&impact=bad&trancheObligationRfa=bad&sortBy=typeScl&sortOrder=bad&page=-1',
    );
    expect(mockUseConformiteSteu).toHaveBeenLastCalledWith(
      {
        year: CURRENT_CONFORMITE_YEAR - 1,
        page: 1,
        pageSize: 20,
      },
      false,
    );
    expect(mockUseConformiteScl).toHaveBeenLastCalledWith(expect.anything(), false);
  });

  it('affiche le tableau STEU par défaut', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [makeSteuRow()], total: 1, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();

    await selectStation();

    // Assert
    expect(screen.getByRole('columnheader', { name: /code sandre/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^nom$/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /capacité nominale/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /conformité réglementaire/i })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /conformité nationale/i })).not.toBeInTheDocument();
  });

  it('change les colonnes quand on bascule vers SCL', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [makeSteuRow()], total: 1, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);
    mockUseConformiteScl.mockReturnValue({
      data: { data: [makeSclRow()], total: 1, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteScl>);
    renderPage();

    // Act
    fireEvent.click(screen.getByRole('radio', { name: /scl/i }));
    await selectSystemeCollecte();

    // Assert
    expect(screen.getByRole('columnheader', { name: /type/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /conformité réglementaire temps pluie/i })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /conformité nationale temps pluie/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /capacité nominale/i })).not.toBeInTheDocument();
  });

  it('affiche uniquement N et N-1 dans le filtre année et déclenche la recherche avec cette année', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [makeSteuRow()], total: 1, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();
    await selectStation();
    const yearSelect = screen.getByLabelText(/année/i);
    fireEvent.change(yearSelect, { target: { value: String(CURRENT_CONFORMITE_YEAR) } });

    // Assert
    expect(screen.getByRole('option', { name: String(CURRENT_CONFORMITE_YEAR) })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: String(CURRENT_CONFORMITE_YEAR - 1) })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: String(CURRENT_CONFORMITE_YEAR - 2) })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(mockUseConformiteSteu).toHaveBeenLastCalledWith(
        expect.objectContaining({ year: CURRENT_CONFORMITE_YEAR, ouvrageDepollutionCode: 'STEU001' }),
        true,
      );
    });
  });

  it('ouvre le détail STEU dans une modale et navigue au suivant', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: {
        data: [
          makeSteuRow({ steuCdn: 101, ouvrageDepollutionCode: 'STEU001' }),
          makeSteuRow({ steuCdn: 102, ouvrageDepollutionCode: 'STEU002', ouvrageDepollutionNom: 'Station Beta' }),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);
    mockUseDetailBilanSteu.mockImplementation(
      (steuCdn) =>
        ({
          data:
            steuCdn === 101
              ? makeSteuDetail({ conformiteLocaleParametresConformesAnneeLb: '2 paramètres A' })
              : makeSteuDetail({ conformiteLocaleParametresConformesAnneeLb: '2 paramètres B' }),
          isLoading: false,
          isError: false,
          error: null,
        }) as unknown as ReturnType<typeof useDetailBilanSteu>,
    );
    renderPage();
    await selectStation();

    // Act
    fireEvent.click(screen.getAllByRole('button', { name: /voir le détail/i })[0]);

    // Assert
    await waitFor(() => {
      expect(screen.getByText(/détail conformité steu/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/paramètres conformes \(réglementaire\)/i)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /actuel/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /avant/i })).toBeInTheDocument();
    expect(screen.getByText('2 paramètres A')).toBeInTheDocument();
    expect(screen.getByText('Bilans avec événements')).toBeInTheDocument();
    expect(screen.queryByText(/national/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /suivant/i }));

    await waitFor(() => {
      expect(screen.getByText('2 paramètres B')).toBeInTheDocument();
    });
  });

  it('copie les informations du tableau depuis la modale de détail', async () => {
    // Arrange
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [makeSteuRow({ ouvrageDepollutionCode: 'STEU777' })], total: 1, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);
    mockUseDetailBilanSteu.mockReturnValue({
      data: makeSteuDetail({ conformiteLocaleParametresConformesAnneeLb: '2 paramètres A' }),
      isLoading: false,
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useDetailBilanSteu>);
    renderPage();
    await selectStation();

    // Act
    fireEvent.click(screen.getByRole('button', { name: /voir le détail/i }));

    await waitFor(() => {
      expect(screen.getByText(/détail conformité steu/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /copier le tableau/i }));

    // Assert
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Métrique\tActuel\tAvant'));
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Paramètres conformes (réglementaire)'));
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('STEU777'));
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('2 paramètres A'));
    });

    expect(screen.getByText(/détail copié/i)).toBeInTheDocument();
    expect(screen.getByText(/les informations du tableau ont été copiées dans le presse-papiers/i)).toBeInTheDocument();
  });

  it('affiche l’état de chargement', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: undefined,
      isLoading: true,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();
    await selectStation();

    // Assert
    expect(screen.getByText(/chargement des données/i)).toBeInTheDocument();
  });

  it('affiche une alerte en cas d’erreur', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: undefined,
      isLoading: false,
      isFetching: false,
      error: new Error('Erreur réseau'),
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();
    await selectStation();

    // Assert
    expect(screen.getByText(/erreur réseau/i)).toBeInTheDocument();
  });

  it('affiche le message vide quand total vaut 0', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [], total: 0, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();
    await selectStation();

    // Assert
    expect(screen.getByText(/aucun résultat trouvé/i)).toBeInTheDocument();
  });

  it('affiche la pagination quand total dépasse la page', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: {
        data: Array.from({ length: 20 }, (_, index) =>
          makeSteuRow({ steuCdn: index + 1, ouvrageDepollutionCode: `STEU${index + 1}` }),
        ),
        total: 45,
        page: 1,
        pageSize: 20,
      },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();
    await selectStation();

    // Assert
    expect(screen.getByRole('navigation', { name: /pagination/i })).toBeInTheDocument();
  });

  it('masque la pagination quand total tient sur une page', async () => {
    // Arrange
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [makeSteuRow()], total: 5, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    // Act
    renderPage();
    await selectStation();

    // Assert
    expect(screen.queryByRole('navigation', { name: /pagination/i })).not.toBeInTheDocument();
  });

  it('affiche le bouton export désactivé sans résultat', () => {
    renderPage();

    expect(screen.getByText(/veuillez sélectionner un ouvrage pour afficher les résultats/i)).toHaveAttribute(
      'role',
      'status',
    );
    expect(screen.queryByRole('button', { name: /exporter csv/i })).not.toBeInTheDocument();
  });

  it('exporte la conformité steu', async () => {
    mockDownloadConformiteSteuExport.mockResolvedValue({ blob: new Blob(['csv']), filename: 'conformite.csv' });
    mockUseConformiteSteu.mockReturnValue({
      data: { data: [makeSteuRow()], total: 1, page: 1, pageSize: 20 },
      isLoading: false,
      isFetching: false,
      error: null,
    } as unknown as ReturnType<typeof useConformiteSteu>);

    renderPage();
    await selectStation();
    fireEvent.click(screen.getByRole('button', { name: /exporter csv/i }));

    await waitFor(() => {
      expect(mockDownloadConformiteSteuExport).toHaveBeenCalledWith(
        expect.objectContaining({ year: Number(CURRENT_CONFORMITE_YEAR - 1), ouvrageDepollutionCode: 'STEU001' }),
      );
    });
  });
});
