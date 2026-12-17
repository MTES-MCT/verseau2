import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CURRENT_TRANSMISSION_YEAR, FIRST_TRANSMISSION_YEAR } from '@lib/dossier';
import { TransmissionASRetardDashboard } from './TransmissionASRetardDashboard';
import { beforeEach, describe, it, vi, expect } from 'vitest';
import { BrowserRouter } from 'react-router';
import { useTransmissionASRetardSteu, useTransmissionASRetardScl } from '../../../hooks/useTransmissionASRetard';
import { downloadTransmissionASRetardSclExport } from '../../../api/transmissionASRetard';

vi.mock('../../../hooks/useTransmissionASRetard', () => ({
  useTransmissionASRetardSteu: vi.fn(() => ({ data: { data: [], total: 25 }, isLoading: false, isFetching: false })),
  useTransmissionASRetardScl: vi.fn(() => ({ data: { data: [], total: 25 }, isLoading: false, isFetching: false })),
}));
vi.mock('../../../api/transmissionASRetard', () => ({
  downloadTransmissionASRetardSteuExport: vi.fn(),
  downloadTransmissionASRetardSclExport: vi.fn(async () => ({ blob: new Blob() })),
}));
vi.mock('../../../helper/fileDownload', () => ({ triggerFileDownload: vi.fn() }));
vi.mock('../../../hooks/useAsyncOuvragesSearch', () => ({
  useAsyncOuvragesSearch: (search: string) => ({
    data: search === 'ST01' ? [{ ouvrageDepollutionCode: 'ST01', ouvrageDepollutionNom: 'Station Nord' }] : [],
  }),
}));
vi.mock('../../../hooks/useAsyncSystemesCollecteSearch', () => ({
  useAsyncSystemesCollecteSearch: (search: string) => ({
    data: search === 'SC01' ? [{ systemeCollecteCode: 'SC01', systemeCollecteNom: 'Collecte Sud' }] : [],
  }),
}));

function renderDashboard(search = '') {
  window.history.replaceState(null, '', `/transmission-as-retard${search}`);
  render(
    <BrowserRouter>
      <TransmissionASRetardDashboard />
    </BrowserRouter>,
  );
}

const params = () => Object.fromEntries(new URLSearchParams(window.location.search));

describe('TransmissionASRetardDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders correctly', () => {
    renderDashboard();
    expect(screen.getByText(/Transmission AS des STEU en retard/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      /veuillez sélectionner un ouvrage pour afficher les résultats/i,
    );
    expect(screen.queryByRole('button', { name: /exporter csv/i })).not.toBeInTheDocument();
  });

  it('restores a SCL link and exports with the same filters as the list', async () => {
    renderDashboard(
      `?mode=scl&systemeCollecteCode=SC01&ouvrageDepollutionCode=ST01&year=${FIRST_TRANSMISSION_YEAR}&sortBy=systemeCollecteNom&sortOrder=ASC&page=2`,
    );
    expect(screen.getByRole('radio', { name: 'SCL' })).toBeChecked();
    expect(screen.getByDisplayValue('Collecte Sud')).toBeInTheDocument();
    const query = {
      year: FIRST_TRANSMISSION_YEAR,
      systemeCollecteCode: 'SC01',
      sortBy: 'systemeCollecteNom',
      sortOrder: 'ASC',
      page: 2,
      pageSize: 10,
    };
    expect(useTransmissionASRetardScl).toHaveBeenLastCalledWith(query, true);
    expect(useTransmissionASRetardSteu).toHaveBeenLastCalledWith(expect.anything(), false);
    const button = screen.getByRole('button', { name: /exporter csv/i });
    fireEvent.click(button);
    expect(downloadTransmissionASRetardSclExport).toHaveBeenCalledWith(query);
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Nom' }));
    expect(params()).toEqual({
      mode: 'scl',
      systemeCollecteCode: 'SC01',
      year: String(FIRST_TRANSMISSION_YEAR),
      sortBy: 'systemeCollecteNom',
      sortOrder: 'DESC',
    });
  });

  it('falls back to the code and defaults for invalid parameters and a sort from the wrong mode', () => {
    renderDashboard('?mode=bad&ouvrageDepollutionCode=ST99&year=2000&sortBy=systemeCollecteNom&sortOrder=bad&page=-1');
    expect(screen.getByDisplayValue('ST99')).toBeInTheDocument();
    expect(useTransmissionASRetardSteu).toHaveBeenLastCalledWith(
      {
        year: CURRENT_TRANSMISSION_YEAR,
        ouvrageDepollutionCode: 'ST99',
        sortBy: 'nbJoursRetard',
        sortOrder: 'DESC',
        page: 1,
        pageSize: 10,
      },
      true,
    );
  });

  it('writes selection, sort and page, resets pagination on year change and restores history', async () => {
    renderDashboard('?source=link&systemeCollecteCode=SC01');
    fireEvent.change(screen.getByPlaceholderText('Rechercher une station'), { target: { value: 'ST01' } });
    fireEvent.click(screen.getByRole('option', { name: 'Station Nord' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nom' }));
    const sorted = {
      source: 'link',
      ouvrageDepollutionCode: 'ST01',
      year: String(CURRENT_TRANSMISSION_YEAR),
      sortBy: 'ouvrageDepollutionNom',
      sortOrder: 'ASC',
    };
    expect(params()).toEqual(sorted);
    fireEvent.click(screen.getByRole('link', { name: '2' }));
    expect(params()).toEqual({ ...sorted, page: '2' });
    fireEvent.change(screen.getByRole('combobox', { name: /année/i }), { target: { value: FIRST_TRANSMISSION_YEAR } });
    expect(params()).toEqual({ ...sorted, year: String(FIRST_TRANSMISSION_YEAR) });
    window.history.back();
    await waitFor(() =>
      expect(useTransmissionASRetardSteu).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, year: CURRENT_TRANSMISSION_YEAR, ouvrageDepollutionCode: 'ST01' }),
        true,
      ),
    );
    window.history.forward();
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: /année/i })).toHaveValue(String(FIRST_TRANSMISSION_YEAR)),
    );
  });

  it('clears selection, sort and page on mode change and restores the station on back', async () => {
    renderDashboard('?source=link&ouvrageDepollutionCode=ST01&sortBy=ouvrageDepollutionNom&sortOrder=ASC&page=2');
    fireEvent.click(screen.getByRole('radio', { name: 'SCL' }));
    expect(params()).toEqual({
      source: 'link',
      mode: 'scl',
      year: String(CURRENT_TRANSMISSION_YEAR),
      sortBy: 'nbJoursRetard',
      sortOrder: 'DESC',
    });
    expect(useTransmissionASRetardScl).toHaveBeenLastCalledWith(expect.anything(), false);
    window.history.back();
    expect(await screen.findByDisplayValue('Station Nord')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Effacer la sélection' }));
    expect(params()).not.toHaveProperty('ouvrageDepollutionCode');
    expect(params()).not.toHaveProperty('page');
    expect(useTransmissionASRetardSteu).toHaveBeenLastCalledWith(expect.anything(), false);
  });
});
