import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerFileDownload } from '../../helper/fileDownload';
import { AutosurveillanceExportsTable } from './AutosurveillanceExportsTable';

vi.mock('../../helper/fileDownload', () => ({ triggerFileDownload: vi.fn() }));

const exportId = '01arz3ndektsv4rrffq69g5fav';
const exportPath = '/api/depot/exports';
const readyExport = {
  exportId,
  libelle: 'Campagne annuelle',
  dateDebutPeriode: '2025-01-01',
  dateFinPeriode: '2025-12-31',
  status: 'ready',
  expiresAt: '2026-12-31T12:00:00.000Z',
};

function renderTable() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AutosurveillanceExportsTable accountKey="owner-subject" isActive />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(triggerFileDownload).mockClear();
});

describe('Mes exports', () => {
  it('loads one page at a time and downloads a ready file directly from the list', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === `${exportPath}/${exportId}/file`) {
        return new Response('<ouvrage />', {
          headers: { 'Content-Disposition': 'attachment; filename="campagne.xml"' },
        });
      }

      expect(url.pathname).toBe(exportPath);
      expect(url.searchParams.get('pageSize')).toBe('10');
      const page = Number(url.searchParams.get('page'));
      const data =
        page === 1
          ? [
              readyExport,
              ...Array.from({ length: 9 }, (_, index) => ({
                ...readyExport,
                exportId: `${exportId.slice(0, -2)}${index + 10}`,
                libelle: `Export ${index + 2}`,
                status: 'failed',
              })),
            ]
          : [{ ...readyExport, exportId: `${exportId.slice(0, -2)}19`, libelle: 'Dernière demande', status: 'failed' }];
      return Response.json({ data, total: 11, page, pageSize: 10 });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderTable();

    expect(await screen.findByRole('cell', { name: 'Campagne annuelle' })).toBeVisible();
    expect(screen.getByText('1 à 10 sur 11')).toBeVisible();
    const download = screen.getByRole('button', { name: 'Télécharger Campagne annuelle' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(download);
    await waitFor(() => expect(triggerFileDownload).toHaveBeenCalledWith(expect.any(Blob), 'campagne.xml'));

    fireEvent.click(screen.getByRole('link', { name: '2' }));
    expect(await screen.findByRole('cell', { name: 'Dernière demande' })).toBeVisible();
    expect(screen.getByText('11 à 11 sur 11')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Télécharger/ })).not.toBeInTheDocument();
  });

  it('refreshes pending exports until they are ready', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        Response.json({ data: [{ ...readyExport, status: 'pending' }], total: 1, page: 1, pageSize: 10 }),
      )
      .mockImplementationOnce(async () => Response.json({ data: [readyExport], total: 1, page: 1, pageSize: 10 }));
    vi.stubGlobal('fetch', fetchMock);
    const advance = async (ms: number) => {
      await act(async () => vi.advanceTimersByTimeAsync(ms));
      await act(async () => vi.advanceTimersByTimeAsync(1));
    };

    renderTable();
    await advance(0);
    expect(screen.getByText('En cours de préparation')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Télécharger/ })).not.toBeInTheDocument();

    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await advance(5_000);
    expect(screen.getByRole('button', { name: 'Télécharger Campagne annuelle' })).toBeEnabled();
    await advance(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
