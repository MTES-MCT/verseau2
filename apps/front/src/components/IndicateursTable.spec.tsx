import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndicateursTable } from './IndicateursTable';

function renderWithResponse(response: Response) {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(response));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <QueryClientProvider client={queryClient}>
      <IndicateursTable />
    </QueryClientProvider>,
  );
}

describe('IndicateursTable', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['une page vide', Response.json({ data: [], total: 0, page: 1, pageSize: 10 })],
    ['un 403 sans ouvrage autorisé', Response.json({ code: 'NO_AUTHORIZED_OUVRAGES' }, { status: 403 })],
  ])('conserve le tableau et ses en-têtes pour %s', async (_description, response) => {
    renderWithResponse(response);

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(await screen.findByText('Aucune donnée à afficher.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { name: 'Principaux indicateurs' })).toBeVisible();

    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: "Système d'assainissement" })).toBeVisible();
    expect(within(table).queryByRole('cell')).not.toBeInTheDocument();
  });

  it.each([
    ['un autre 403', Response.json({ message: 'User is not linked to an intervenant' }, { status: 403 })],
    ['une erreur serveur', Response.json({ code: 'NO_AUTHORIZED_OUVRAGES' }, { status: 500 })],
  ])("affiche l'erreur de chargement pour %s", async (_description, response) => {
    renderWithResponse(response);

    expect(await screen.findByText('Une erreur est survenue lors du chargement des indicateurs.')).toBeVisible();
    expect(screen.queryByText('Aucune donnée à afficher.')).not.toBeInTheDocument();
  });
});
