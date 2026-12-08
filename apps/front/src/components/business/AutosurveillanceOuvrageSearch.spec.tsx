import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/apiClient';
import { searchOuvrages, searchSystemesCollecte } from '../../api/mesures';
import { AutosurveillanceOuvrageSearch } from './AutosurveillanceOuvrageSearch';

vi.mock('../../api/mesures', () => ({
  searchOuvrages: vi.fn(),
  searchSystemesCollecte: vi.fn(),
}));

const renderSearch = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AutosurveillanceOuvrageSearch
        accountKey="account"
        selected={[{ typeOuvrage: 'steu', codeSandre: 'STEU1', label: 'Station Alpha' }]}
        onAdd={vi.fn()}
        disabled={false}
      />
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Recherche d’ouvrages pour un export', () => {
  it('hides already added ouvrages and distinguishes a search with no results', async () => {
    vi.mocked(searchOuvrages).mockResolvedValue([
      { ouvrageDepollutionCode: 'STEU1', ouvrageDepollutionNom: 'Station Alpha' },
    ]);
    vi.mocked(searchSystemesCollecte).mockResolvedValue([]);

    renderSearch();
    fireEvent.change(screen.getByRole('combobox', { name: /Rechercher un ouvrage/ }), { target: { value: 'Alpha' } });
    expect(await screen.findByText('Les ouvrages trouvés sont déjà ajoutés.')).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Station Alpha (STEU1)' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Type d’ouvrage' }), { target: { value: 'scl' } });
    fireEvent.change(screen.getByRole('combobox', { name: /Rechercher un ouvrage/ }), { target: { value: 'Beta' } });
    expect(await screen.findByText('Aucun ouvrage ne correspond à la recherche.')).toBeVisible();
    expect(searchOuvrages).toHaveBeenCalledExactlyOnceWith('Alpha');
    expect(searchSystemesCollecte).toHaveBeenCalledExactlyOnceWith('Beta');
  });

  it('explains the absence of authorized ouvrages', async () => {
    vi.mocked(searchOuvrages).mockRejectedValue(new ApiError('Forbidden', 403, 'Forbidden', 'NO_AUTHORIZED_OUVRAGES'));

    renderSearch();
    fireEvent.change(screen.getByRole('combobox', { name: /Rechercher un ouvrage/ }), { target: { value: 'Paris' } });

    expect(await screen.findByText('Vous n’avez accès à aucun ouvrage pour cette recherche.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ajouter l’ouvrage' })).toBeDisabled();
  });
});
