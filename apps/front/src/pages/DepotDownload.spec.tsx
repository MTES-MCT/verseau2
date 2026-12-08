import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutosurveillanceExportRequest } from '../api/autosurveillanceExport';
import { AuthContext, type AuthContextValue } from '../contexts/authContextDefinition';
import { triggerFileDownload } from '../helper/fileDownload';
import { AppRoutes } from '../routes';
import { DepotDownloadPage } from './DepotDownload';

vi.mock('../helper/fileDownload', () => ({ triggerFileDownload: vi.fn() }));

const exportId = 'c0d0e0f0-1111-4111-8111-111111111111';
const exportPath = '/api/depot/exports';
const statusPath = `${exportPath}/${exportId}/status`;
const filePath = `${exportPath}/${exportId}/file`;
const fetchMock = vi.fn<typeof fetch>();
const auth: AuthContextValue = {
  authenticatedUser: {
    user: {
      cerbereId: 'subject-a',
      prenom: 'Camille',
      nom: 'Durand',
      mel: 'camille@example.test',
      itvCdn: 42,
      isExpertNational: false,
    },
    intervenant: { itvCdn: 42, nom: 'Intervenant test' },
    isExpertNational: false,
  },
  login: vi.fn(),
  logout: vi.fn(),
  refreshUser: vi.fn(),
  isAuthenticated: true,
  isLoading: false,
};

function renderPage(account = auth, initialPath: string = AppRoutes.DEPOT_DOWNLOAD) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthContext.Provider value={account}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path={AppRoutes.DEPOT_DOWNLOAD} element={<DepotDownloadPage />} />
            <Route path={AppRoutes.DEPOT_EXPORTS} element={<DepotDownloadPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

function fillPeriodAndLabel(libelle: string) {
  fireEvent.change(screen.getByLabelText(/Libellé de la demande/), { target: { value: libelle } });
  fireEvent.change(screen.getByLabelText('Date de début'), { target: { value: '2025-01-01' } });
  fireEvent.change(screen.getByLabelText('Date de fin'), { target: { value: '2025-12-31' } });
}

async function addOuvrage(term: string, option: string) {
  fireEvent.change(screen.getByRole('combobox', { name: /Rechercher un ouvrage/ }), { target: { value: term } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter l’ouvrage' }));
}

const submitForm = () => fireEvent.click(screen.getByRole('button', { name: 'Demander le fichier' }));

const callsFor = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => new URL(String(url), window.location.origin).pathname === path);

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(triggerFileDownload).mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('DEV', false);
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Télécharger des données d’autosurveillance', () => {
  it('switches between the form and export history without clearing the draft', async () => {
    fetchMock.mockImplementation(async () => Response.json({ data: [], total: 0, page: 1, pageSize: 10 }));
    renderPage();
    const formTab = screen.getByRole('tab', { name: 'Demander un export' });
    const exportsTab = screen.getByRole('tab', { name: 'Mes exports' });
    expect(formTab).toHaveAttribute('aria-selected', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
    fillPeriodAndLabel('Campagne 2025');

    fireEvent.click(exportsTab);
    expect(exportsTab).toHaveAttribute('aria-selected', 'true');
    const exportsPanel = screen.getByRole('tabpanel', { name: 'Mes exports' });
    expect(await within(exportsPanel).findByText('Aucune demande d’export en cours de validité.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Demander le fichier' })).not.toBeInTheDocument();

    fireEvent.keyDown(exportsTab, { key: 'ArrowLeft' });
    expect(formTab).toHaveAttribute('aria-selected', 'true');
    const formPanel = screen.getByRole('tabpanel', { name: 'Demander un export' });
    expect(within(formPanel).getByLabelText(/Libellé de la demande/)).toHaveValue('Campagne 2025');
    expect(callsFor(exportPath)).toHaveLength(1);
  });

  it('opens the export history tab directly from its URL', async () => {
    fetchMock.mockImplementation(async () => Response.json({ data: [], total: 0, page: 1, pageSize: 10 }));
    renderPage(auth, AppRoutes.DEPOT_EXPORTS);

    expect(screen.getByRole('tab', { name: 'Mes exports' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Aucune demande d’export en cours de validité.')).toBeVisible();
  });

  it('explains invalid criteria and does not submit', () => {
    renderPage();
    expect(screen.getByLabelText(/Libellé de la demande/)).toHaveValue('');
    expect(screen.getByLabelText('Date de début')).toHaveValue('');
    expect(screen.getByLabelText('Date de fin')).toHaveValue('');
    fillPeriodAndLabel('   ');
    fireEvent.change(screen.getByLabelText('Date de fin'), { target: { value: '2025-01-01' } });
    expect(screen.getByRole('radio', { name: 'Brut' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Qualifié' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Autosurveillance' }));

    submitForm();

    expect(screen.getByRole('alert')).toHaveTextContent('Vérifiez les champs signalés');
    expect(screen.getByLabelText(/Libellé de la demande/)).toBeInvalid();
    expect(screen.getByText('La date de début doit être antérieure à la date de fin.')).toBeVisible();
    expect(screen.getByText(/Sélectionnez entre 1 et 50 ouvrages/)).toBeVisible();
    expect(screen.getAllByText('Sélectionnez au moins un type de données.')).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    {
      steus: [{ ouvrageDepollutionCode: 'STEU1', ouvrageDepollutionNom: 'Station Alpha' }],
      label: 'Station Alpha (STEU1) (STEU)',
    },
    { steus: [], label: 'Réseau Beta (SCL1) (SCL)' },
  ])('prefills development requests with $label and lets users remove it', async ({ steus, label }) => {
    vi.stubEnv('DEV', true);
    fetchMock.mockImplementation(async (input) => {
      const { pathname } = new URL(String(input), window.location.origin);
      switch (pathname) {
        case '/api/mesures/ouvrages':
          return Response.json(steus);
        case '/api/mesures/systemes-collecte':
          return Response.json([{ systemeCollecteCode: 'SCL1', systemeCollecteNom: 'Réseau Beta' }]);
        case '/api/depot/droits-de-depot':
          return Response.json({ authorized: false });
        default:
          throw new Error(`Unexpected request: ${pathname}`);
      }
    });

    renderPage();

    const year = new Date().getFullYear() - 1;
    expect(screen.getByLabelText(/Libellé de la demande/)).toHaveValue(`Export de test ${year}`);
    expect(screen.getByLabelText('Date de début')).toHaveValue(`${year}-01-01`);
    expect(screen.getByLabelText('Date de fin')).toHaveValue(`${year}-12-31`);
    const remove = await screen.findByRole('button', { name: `Retirer ${label}` });
    expect(callsFor(exportPath)).toHaveLength(0);

    fireEvent.click(remove);
    expect(screen.getByText('Ouvrages sélectionnés : 0 / 50')).toBeVisible();
  });

  it('uses the role check to disable a known unavailable qualified flux', async () => {
    fetchMock.mockImplementation(async (url) => {
      const { pathname } = new URL(String(url), window.location.origin);
      switch (pathname) {
        case '/api/mesures/ouvrages':
          return Response.json([{ ouvrageDepollutionCode: 'STEU1', ouvrageDepollutionNom: 'Station Alpha' }]);
        case '/api/depot/droits-de-depot':
          return Response.json({ authorized: false, errorCode: 'FLUX_QUALIFIE_INTERDIT' });
        default:
          throw new Error(`Unexpected request: ${pathname}`);
      }
    });

    renderPage();
    await addOuvrage('Alpha', 'Station Alpha (STEU1)');

    expect(
      await screen.findByText('Votre compte ne permet pas de demander un flux qualifié pour ces ouvrages.'),
    ).toBeVisible();
    expect(screen.getByRole('radio', { name: 'Qualifié' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Brut' })).toBeEnabled();
  });

  it('submits a mixed selection, reuses the request ID for a retry, and downloads the named file', async () => {
    const submitted: AutosurveillanceExportRequest[] = [];
    let statusReads = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = new URL(String(input), window.location.origin);
      expect(init?.credentials).toBe('include');
      switch (url.pathname) {
        case '/api/mesures/ouvrages':
          expect(url.searchParams.get('search')).toBe('Alpha');
          return Response.json([{ ouvrageDepollutionCode: 'STEU1', ouvrageDepollutionNom: 'Station Alpha' }]);
        case '/api/mesures/systemes-collecte':
          expect(url.searchParams.get('search')).toBe('Beta');
          return Response.json([{ systemeCollecteCode: 'SCL1', systemeCollecteNom: 'Réseau Beta' }]);
        case '/api/depot/droits-de-depot':
          expect(url.searchParams.get('isFluxQualifie')).toBe('true');
          return Response.json({ authorized: true });
        case exportPath:
          expect(init?.method).toBe('POST');
          submitted.push(JSON.parse(String(init?.body)) as AutosurveillanceExportRequest);
          return submitted.length < 3
            ? Response.json({ message: 'Détail technique' }, { status: 503 })
            : Response.json({ exportId }, { status: 202 });
        case statusPath:
          statusReads += 1;
          return statusReads === 1
            ? Response.json({ message: 'Détail technique' }, { status: 502 })
            : Response.json({ exportId, status: 'ready' });
        case filePath:
          return new Response('<ouvrage />', {
            headers: { 'Content-Disposition': 'attachment; filename="autosurveillance.xml"' },
          });
        default:
          throw new Error(`Unexpected request: ${url.pathname}`);
      }
    });

    const page = renderPage();
    fillPeriodAndLabel('  Campagne 2025  ');
    await addOuvrage('Alpha', 'Station Alpha (STEU1)');
    fireEvent.change(screen.getByRole('combobox', { name: 'Type d’ouvrage' }), { target: { value: 'scl' } });
    await addOuvrage('Beta', 'Réseau Beta (SCL1)');
    expect(screen.getByText('Ouvrages sélectionnés : 2 / 50')).toBeVisible();
    const qualified = screen.getByRole('radio', { name: 'Qualifié' });
    await waitFor(() => expect(qualified).toBeEnabled());
    fireEvent.click(qualified);
    fireEvent.click(screen.getByRole('checkbox', { name: /RSDE/ }));
    expect(callsFor(exportPath)).toHaveLength(0);

    submitForm();
    expect(await screen.findByRole('alert')).toHaveTextContent('momentanément indisponible');
    submitForm();
    await waitFor(() => expect(submitted).toHaveLength(2));
    expect(await screen.findByRole('alert')).toHaveTextContent('momentanément indisponible');
    expect(submitted[1]).toEqual(submitted[0]);
    fireEvent.change(screen.getByLabelText(/Libellé de la demande/), { target: { value: 'Autre libellé' } });
    submitForm();

    const retry = await screen.findByRole('button', { name: 'Vérifier à nouveau l’état de la demande' });
    expect(submitted[2].requestId).not.toBe(submitted[0].requestId);
    expect(submitted[0]).toMatchObject({
      libelle: 'Campagne 2025',
      dateDebutPeriode: '2025-01-01',
      dateFinPeriode: '2025-12-31',
      typeFlux: 'qualifie',
      ouvrages: [
        { typeOuvrage: 'scl', codeSandre: 'SCL1' },
        { typeOuvrage: 'steu', codeSandre: 'STEU1' },
      ],
      autosurveillance: true,
      rsde: true,
    });
    expect(screen.queryByText('Détail technique')).not.toBeInTheDocument();
    fireEvent.click(retry);

    const download = await screen.findByRole('button', { name: 'Télécharger le fichier' });
    expect(callsFor(filePath)).toHaveLength(0);
    expect(callsFor(exportPath)).toHaveLength(3);
    fireEvent.click(download);
    await waitFor(() => expect(triggerFileDownload).toHaveBeenCalledWith(expect.any(Blob), 'autosurveillance.xml'));
    page.unmount();

    const otherAccount = renderPage({
      ...auth,
      authenticatedUser: {
        ...auth.authenticatedUser!,
        user: { ...auth.authenticatedUser!.user, cerbereId: 'subject-b' },
      },
    });
    expect(screen.getByRole('button', { name: 'Demander le fichier' })).toBeVisible();
    expect(statusReads).toBe(2);
    otherAccount.unmount();

    renderPage();
    expect(await screen.findByRole('button', { name: 'Télécharger le fichier' })).toBeVisible();
    expect(statusReads).toBe(3);
    expect(callsFor(exportPath)).toHaveLength(3);
  });

  it('polls every five seconds, pauses on a read error, and stops on a failed export', async () => {
    vi.useFakeTimers();
    sessionStorage.setItem('autosurveillance-export:["subject-a",42]', exportId);
    fetchMock
      .mockImplementationOnce(async () => Response.json({ exportId, status: 'pending' }))
      .mockImplementationOnce(async () => Response.json({}, { status: 504 }))
      .mockImplementationOnce(async () => Response.json({ exportId, status: 'pending' }))
      .mockImplementationOnce(async () => Response.json({ exportId, status: 'failed' }));

    const advance = async (ms: number) => {
      await act(async () => vi.advanceTimersByTimeAsync(ms));
      await act(async () => vi.advanceTimersByTimeAsync(1));
    };

    renderPage();
    await advance(0);
    expect(screen.getByText('Votre fichier est en cours de préparation…')).toBeVisible();
    expect(callsFor(statusPath)).toHaveLength(1);
    await advance(4_000);
    expect(callsFor(statusPath)).toHaveLength(1);
    await advance(1_000);
    expect(screen.getByRole('alert')).toHaveTextContent('momentanément indisponible');
    await advance(15_000);
    expect(callsFor(statusPath)).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Vérifier à nouveau l’état de la demande' }));
    await advance(0);
    expect(callsFor(statusPath)).toHaveLength(3);
    await advance(5_000);
    expect(screen.getByRole('alert')).toHaveTextContent('La préparation du fichier a échoué.');
    await advance(15_000);
    expect(callsFor(statusPath)).toHaveLength(4);
    expect(callsFor(exportPath)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Télécharger le fichier' })).not.toBeInTheDocument();
  });
});
