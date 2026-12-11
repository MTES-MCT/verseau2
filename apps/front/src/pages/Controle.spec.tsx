import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import {
  ControleName,
  DepotStatus,
  ErrorCode,
  EvenementType,
  MasaStatus,
  SandreAcceptationStatus,
  type ControleDto,
  type ControleSandreDto,
  type MasaDto,
} from '@lib/dossier';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlePage, type ControleLocationState } from './Controle';
import * as depotApi from '../api/depot';
import { AppRoutes, getControleRoute } from '../routes';

vi.mock('../api/depot', async () => {
  const actual = await vi.importActual<typeof import('../api/depot')>('../api/depot');

  return {
    ...actual,
    fetchDepotStatus: vi.fn(),
    fetchControles: vi.fn(),
    fetchControlesSandre: vi.fn(),
    fetchMasa: vi.fn(),
  };
});

const mockFetchDepotStatus = vi.mocked(depotApi.fetchDepotStatus);
const mockFetchControles = vi.mocked(depotApi.fetchControles);
const mockFetchControlesSandre = vi.mocked(depotApi.fetchControlesSandre);
const mockFetchMasa = vi.mocked(depotApi.fetchMasa);

const testDate = new Date('2024-01-01T00:00:00.000Z');

function makeControle(overrides: Partial<ControleDto> = {}): ControleDto {
  return {
    id: 'controle-id',
    name: ControleName.CTL002,
    success: true,
    createdAt: testDate,
    updatedAt: testDate,
    ...overrides,
  };
}

function makeControleSandre(overrides: Partial<ControleSandreDto> = {}): ControleSandreDto {
  return {
    id: 'sandre-id',
    acceptationStatus: SandreAcceptationStatus.CONFORMANT,
    isConformant: true,
    createdAt: testDate,
    updatedAt: testDate,
    ...overrides,
  };
}

function makeMasa(overrides: Partial<MasaDto> = {}): MasaDto {
  return {
    id: 'masa-id',
    numeroDepotVerseau1: 'V1-123',
    statut: MasaStatus.INTEGRATION_PARTIELLE,
    rapport: 'Rapport MASA',
    createdAt: testDate,
    updatedAt: testDate,
    ...overrides,
  };
}

function renderControlePage(state: ControleLocationState | null = { numeroDepotVerseau1: 'V1-123' }) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <MemoryRouter initialEntries={[{ pathname: getControleRoute('depot-1'), state }]}>
      <QueryClientProvider client={queryClient}>
        <Routes>
          <Route path={AppRoutes.CONTROLE} element={<ControlePage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function clickFilterCard(label: 'Succès' | 'Avertissement' | 'Erreur' | 'Information') {
  const clickableStatCard = screen.getByTestId(`clickable-stat-card-${label}`);
  const button = clickableStatCard.querySelector('button');

  expect(button).toBeInTheDocument();
  fireEvent.click(button!);
}

async function waitForLoadedPage() {
  await screen.findByRole('heading', { name: /résultats des contrôles/i, level: 1 });
}

describe('ControlePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockFetchDepotStatus.mockResolvedValue({
      status: DepotStatus.EN_COURS_DE_TRAITEMENT,
      antivirusTechnicalFailure: false,
    });
    mockFetchControles.mockResolvedValue([
      makeControle({
        id: 'roseau-warning',
        name: ControleName.CTL004,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
      }),
      makeControle({ id: 'roseau-success', name: ControleName.CTL002, success: true }),
    ]);
    mockFetchControlesSandre.mockResolvedValue([
      makeControleSandre({
        id: 'sandre-error',
        acceptationStatus: SandreAcceptationStatus.NON_CONFORMANT,
        isConformant: false,
        errors: [{ code: 'SANDRE_001', message: 'Erreur SANDRE', location: '/root' }],
      }),
      makeControleSandre({
        id: 'sandre-success',
        acceptationStatus: SandreAcceptationStatus.CONFORMANT,
        isConformant: true,
        errors: [],
      }),
    ]);
    mockFetchMasa.mockResolvedValue(makeMasa({ statut: MasaStatus.INTEGRATION_PARTIELLE }));
  });

  it('explains a technical antivirus rejection when opened directly without any control results', async () => {
    mockFetchDepotStatus.mockResolvedValue({ status: DepotStatus.REJETE, antivirusTechnicalFailure: true });
    mockFetchControles.mockResolvedValue([]);
    mockFetchControlesSandre.mockResolvedValue([]);
    mockFetchMasa.mockResolvedValue(null);

    renderControlePage(null);

    expect(await screen.findByText('Dépôt rejeté')).toBeVisible();
    expect(
      screen.getByText(
        /Le dépôt a été rejeté car le contrôle antivirus n[’']a pas pu être effectué\. Veuillez réessayer ultérieurement\./,
      ),
    ).toBeVisible();
    expect(screen.queryByText('Aucun contrôle trouvé')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /intégration des données/i })).not.toBeInTheDocument();
  });

  it('explains that the antivirus detected a threat when that caused the rejection', async () => {
    mockFetchDepotStatus.mockResolvedValue({
      status: DepotStatus.REJETE,
      antivirusTechnicalFailure: false,
      antivirusThreatDetected: true,
    });
    mockFetchControles.mockResolvedValue([]);
    mockFetchControlesSandre.mockResolvedValue([]);
    mockFetchMasa.mockResolvedValue(null);

    renderControlePage(null);

    expect(
      await screen.findByText('Le dépôt a été rejeté car le contrôle antivirus a détecté une menace dans le fichier.'),
    ).toBeVisible();
    expect(screen.queryByText(/veuillez réessayer ultérieurement/i)).not.toBeInTheDocument();
  });

  it('reports a scanner rejection without claiming a threat was detected', async () => {
    mockFetchDepotStatus.mockResolvedValue({ status: DepotStatus.REJETE, antivirusRejected: true });
    renderControlePage(null);
    expect(await screen.findByText('Le fichier a été refusé par le contrôle antivirus.')).toBeVisible();
  });

  it('shows a general rejection message when the deposit was not rejected by antivirus', async () => {
    mockFetchDepotStatus.mockResolvedValue({ status: DepotStatus.REJETE, antivirusTechnicalFailure: false });
    mockFetchControles.mockResolvedValue([]);
    mockFetchControlesSandre.mockResolvedValue([]);
    mockFetchMasa.mockResolvedValue(null);

    renderControlePage(null);

    expect(await screen.findByText('Dépôt rejeté')).toBeVisible();
    expect(screen.getByText('Le fichier de ce dépôt n’a pas pu être intégré.')).toBeVisible();
    expect(screen.queryByText(/le contrôle antivirus/i)).not.toBeInTheDocument();
  });

  it('keeps the usual empty state when the deposit has not been rejected', async () => {
    mockFetchControles.mockResolvedValue([]);
    mockFetchControlesSandre.mockResolvedValue([]);
    mockFetchMasa.mockResolvedValue(null);

    renderControlePage(null);

    expect(await screen.findByText('Aucun contrôle trouvé')).toBeVisible();
    expect(screen.queryByText('Dépôt rejeté')).not.toBeInTheDocument();
  });

  it('applies the shared filter across the three sections and hides empty sections', async () => {
    renderControlePage();

    await waitForLoadedPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /contrôles métiers/i, level: 2 })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /contrôles sandre/i, level: 2 })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /intégration des données/i, level: 2 })).toBeInTheDocument();
    });

    clickFilterCard('Avertissement');

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /contrôles métiers/i, level: 2 })).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /contrôles sandre/i, level: 2 })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /intégration des données/i, level: 2 })).not.toBeInTheDocument();
    });
  });

  it('counts Sandre warnings as avertissements and includes them only in the warning filter', async () => {
    mockFetchControles.mockResolvedValue([]);
    mockFetchMasa.mockResolvedValue(null);
    mockFetchControlesSandre.mockResolvedValue([
      makeControleSandre({
        errors: [{ code: 'MISSING_XML_DECLARATION', message: 'Déclaration XML absente', severite: 'Warning' }],
      }),
    ]);

    renderControlePage();

    const row = await screen.findByRole('row', { name: /acceptation: conforme/i });
    expect(within(row).getByText('Avertissement')).toHaveClass('fr-badge--warning');
    expect(within(screen.getByTestId('clickable-stat-card-Avertissement')).getByText('1')).toBeInTheDocument();
    expect(within(screen.getByTestId('clickable-stat-card-Erreur')).getByText('0')).toBeInTheDocument();

    clickFilterCard('Erreur');
    expect(screen.getByText('Déclaration XML absente')).toBeInTheDocument();
    clickFilterCard('Avertissement');
    expect(screen.queryByText('Déclaration XML absente')).not.toBeInTheDocument();
    clickFilterCard('Avertissement');
    expect(screen.getByText('Déclaration XML absente')).toBeInTheDocument();
  });

  it('shows no table when the selected filter matches no row', async () => {
    mockFetchControles.mockResolvedValue([
      makeControle({
        id: 'roseau-warning-only',
        name: ControleName.CTL004,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
      }),
    ]);
    mockFetchControlesSandre.mockResolvedValue([
      makeControleSandre({
        id: 'sandre-success-only',
        acceptationStatus: SandreAcceptationStatus.CONFORMANT,
        isConformant: true,
        errors: [],
      }),
    ]);
    mockFetchMasa.mockResolvedValue(makeMasa({ statut: MasaStatus.INTEGRATION_PARTIELLE }));

    renderControlePage();

    await waitForLoadedPage();
    clickFilterCard('Avertissement');

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /contrôles métiers/i, level: 2 })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /contrôles sandre/i, level: 2 })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /intégration des données/i, level: 2 })).not.toBeInTheDocument();
    });

    expect(screen.getByTestId('clickable-stat-card-Erreur')).toBeInTheDocument();
    expect(screen.queryByTestId('no-controls-alert')).not.toBeInTheDocument();
  });

  it('shows the MASA unavailable message when integration data is missing', async () => {
    mockFetchMasa.mockResolvedValue(null);

    renderControlePage();

    await waitForLoadedPage();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /intégration des données/i, level: 2 })).toBeInTheDocument();
      expect(screen.getByText(/aucune donnée d'intégration/i)).toBeInTheDocument();
    });
  });

  it('shows PFAS controls in a dedicated section with warning status', async () => {
    mockFetchControles.mockResolvedValue([
      makeControle({
        id: 'roseau-warning',
        name: ControleName.CTL004,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
      }),
      makeControle({
        id: 'pfas-information',
        name: ControleName.CTL201,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_201,
        errorParams: ['2024-06-01'],
      }),
      makeControle({
        id: 'pfas-fluorure-warning',
        name: ControleName.CTL202,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_202,
        errorParams: ['2024-06-02'],
      }),
      makeControle({
        id: 'pfas-organic-carbon-warning',
        name: ControleName.CTL203,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_203,
        errorParams: ['2024-06-03'],
      }),
      makeControle({
        id: 'pfas-aof-fluorure-warning',
        name: ControleName.CTL204,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_204,
        errorParams: ['FLUORURE', '2024-06-04'],
      }),
      makeControle({
        id: 'pfas-lq-warning',
        name: ControleName.CTL205,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_205,
        errorParams: ['5980, 5979', '2024-06-05'],
      }),
      makeControle({
        id: 'pfas-quantified-information',
        name: ControleName.CTL207,
        success: false,
        evenementType: EvenementType.INFORMATION,
        error: ErrorCode.E2_207,
        errorParams: ['8986, 6025'],
      }),
      makeControle({
        id: 'pfas-incomplete-warning',
        name: ControleName.CTL208,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_208,
        errorParams: ['22', '2024-06-06', '8858'],
      }),
      makeControle({
        id: 'pfas-excluding-tfa-incomplete-warning',
        name: ControleName.CTL209,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_209,
        errorParams: ['21', '2024-06-07', '7991'],
      }),
      makeControle({
        id: 'pfas-campaign-parameters-warning',
        name: ControleName.CTL210,
        success: false,
        evenementType: EvenementType.AVERTISSEMENT,
        error: ErrorCode.E2_210,
        errorParams: ['2024-06-08', 'DBO5, MES'],
      }),
    ]);
    mockFetchControlesSandre.mockResolvedValue([]);
    mockFetchMasa.mockResolvedValue(null);

    renderControlePage();

    await waitForLoadedPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /contrôles métiers/i, level: 2 })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /contrôles PFAS/i, level: 2 })).toBeInTheDocument();
      expect(screen.getByTestId('clickable-stat-card-Avertissement')).toBeInTheDocument();
      expect(screen.getByTestId('clickable-stat-card-Information')).toBeInTheDocument();
      expect(screen.getByText(/Paramètre AOF \(code 8986\) absent pour la date 2024-06-01/i)).toBeInTheDocument();
      expect(screen.getByText(/Paramètre Fluorure \(code 7073\) absent pour la date 2024-06-02/i)).toBeInTheDocument();
      expect(screen.getByText(/Carbone organique \(code 1841\) absent pour la date 2024-06-03/i)).toBeInTheDocument();
      expect(
        screen.getByText(/AOF présent mais fluorure absent pour la date 2024-06-04, interprétation impossible/i),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /La Limite de Quantification \(LQ\) attendue est supérieure à celle de la circulaire pour le\(s\) paramètre\(s\) \[5980, 5979\], pour la date 2024-06-05/i,
        ),
      ).toBeInTheDocument();
      expect(screen.getByText(/Les codes suivants sont quantifiés : 8986, 6025\./i)).toBeInTheDocument();
      expect(
        screen.getByText(
          /Le nombre de paramètres mesurés est égal à 22 pour la campagne de mesure en date de 2024-06-06 \(< à 23\), les codes suivants sont manquant: 8858\./i,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /Le nombre de paramètres PFAS réglementaires hors TFA mesurés est égal à 21 pour la campagne de mesure en date de 2024-06-07 \(< à 22\), les codes suivants sont manquants : 7991\./i,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /Les paramètres \(complémentaires et de suivi habituel\) pour la campagne PFAS du 2024-06-08 sont manquants: DBO5, MES\./i,
        ),
      ).toBeInTheDocument();
    });
  });
});
