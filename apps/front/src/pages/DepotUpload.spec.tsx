import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DepotStatus } from '@lib/dossier';
import { DepotUploadPage } from './DepotUpload';
import { initializeUpload, uploadDepotFile, completeUpload, checkDroitsDeDepot } from '../api/depot';

vi.mock('../api/depot', () => ({
  initializeUpload: vi.fn(),
  uploadDepotFile: vi.fn(),
  completeUpload: vi.fn(),
  checkDroitsDeDepot: vi.fn(),
}));
vi.mock('../api/referentiel', () => ({ fetchParametresFromCodes: vi.fn().mockResolvedValue([]) }));

class AnalysisWorker {
  onmessage!: (event: MessageEvent) => void;
  terminate = vi.fn();

  postMessage() {
    queueMicrotask(() => {
      this.send({
        type: 'success',
        result: {
          scenario: {},
          cdOuvrageDepollutionList: ['123'],
          cdSystemeCollecteList: [],
          params: [],
          totalAnalyses: 0,
          isFluxQualifie: false,
        },
      });
    });
  }

  send(data: unknown) {
    this.onmessage(new MessageEvent('message', { data }));
  }
}

function selectFile(name = 'test.xml') {
  const file = new File(['<root/>'], name);
  fireEvent.change(screen.getByLabelText(/Sélectionner un fichier|Remplacer le fichier/), {
    target: { files: [file] },
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <DepotUploadPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  selectFile();
}

async function confirm() {
  const button = await screen.findByRole('button', { name: 'Confirmer le dépôt' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return button;
}

describe('Dépôt direct', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.stubGlobal('Worker', AnalysisWorker);
    vi.clearAllMocks();
    vi.mocked(checkDroitsDeDepot).mockResolvedValue({ authorized: true });
    vi.mocked(initializeUpload).mockResolvedValue({
      depotId: 'dep_123',
      uploadUrl: 'https://s3.test/upload',
      headers: { 'Content-Type': 'application/xml' },
      expiresAt: new Date(Date.now() + 900000).toISOString(),
    });
    vi.mocked(uploadDepotFile).mockResolvedValue(undefined);
    vi.mocked(completeUpload).mockResolvedValue({
      id: 'dep_123',
      nomOriginalFichier: 'test.xml',
      status: DepotStatus.EN_COURS_DE_TRAITEMENT,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it('reviews automatically, waits for S3 and offers a new deposit after confirmation', async () => {
    let uploaded!: () => void;
    vi.mocked(uploadDepotFile).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        uploaded = resolve;
      }),
    );
    renderPage();
    expect(screen.getByRole('progressbar', { name: /Analyse du fichier en cours/ })).toBeVisible();
    await screen.findByText('Droits de dépôt vérifiés');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(initializeUpload).not.toHaveBeenCalled();
    const button = await confirm();
    await screen.findByRole('status');
    expect(button).toBeDisabled();
    expect(completeUpload).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Remplacer le fichier')).toBeDisabled();
    uploaded();
    expect(await screen.findByRole('link', { name: 'Consulter le dépôt' })).toHaveAttribute(
      'href',
      '/controle/dep_123',
    );
    expect(completeUpload).toHaveBeenCalledExactlyOnceWith('dep_123');
    fireEvent.click(screen.getByRole('button', { name: 'Déposer un autre fichier' }));
    expect(await screen.findByLabelText('Sélectionner un fichier')).toBeEnabled();
    expect(screen.queryByText('test.xml')).not.toBeInTheDocument();
  });

  it('reports progress and ignores late messages after replacement or cancellation', () => {
    const workers: AnalysisWorker[] = [];
    vi.spyOn(AnalysisWorker.prototype, 'postMessage').mockImplementation(function (this: AnalysisWorker) {
      workers.push(this);
      this.send({ type: 'progress', percent: workers.length * 25 });
    });
    renderPage();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    selectFile();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    workers[0].send({ type: 'error' });
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(checkDroitsDeDepot).not.toHaveBeenCalled();
  });

  it('accepts a replacement after a parse error and clears the review on cancel', async () => {
    vi.spyOn(AnalysisWorker.prototype, 'postMessage').mockImplementationOnce(function (this: AnalysisWorker) {
      this.send({ type: 'error' });
    });
    renderPage();
    await screen.findByText('Impossible de lire ce fichier');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    const input = screen.getByLabelText('Remplacer le fichier');
    expect(checkDroitsDeDepot).not.toHaveBeenCalled();
    selectFile('corrected.XML');
    await screen.findByText('Droits de dépôt vérifiés');
    expect(screen.getByLabelText('Remplacer le fichier')).toBe(input);
    expect(screen.getByText('corrected.XML')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByLabelText('Sélectionner un fichier')).toBe(input);
    expect(screen.queryByText('Informations du fichier')).not.toBeInTheDocument();
    expect(initializeUpload).not.toHaveBeenCalled();
  });

  it('blocks submission while permissions are unavailable and allows retry', async () => {
    vi.mocked(checkDroitsDeDepot).mockRejectedValueOnce(new Error('Unavailable'));
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Réessayer la vérification' });
    expect(screen.getByRole('button', { name: 'Confirmer le dépôt' })).toBeDisabled();
    fireEvent.click(retry);
    await screen.findByText('Droits de dépôt vérifiés');
    expect(screen.getByRole('button', { name: 'Confirmer le dépôt' })).toBeEnabled();
    expect(initializeUpload).not.toHaveBeenCalled();
  });

  it('discards the previous upload session when replacing a file with the same name', async () => {
    vi.mocked(completeUpload).mockRejectedValueOnce(new Error('API unavailable'));
    renderPage();
    await confirm();
    await screen.findByText('Le dépôt n’a pas pu être confirmé');
    selectFile();
    expect(screen.getByRole('progressbar')).toBeVisible();
    await confirm();
    await screen.findByText('Votre dépôt a bien été enregistré');
    expect(initializeUpload).toHaveBeenCalledTimes(2);
    expect(uploadDepotFile).toHaveBeenCalledTimes(2);
  });

  it('retries only confirmation after its failure', async () => {
    vi.mocked(completeUpload).mockRejectedValueOnce(new Error('API unavailable'));
    renderPage();
    await confirm();
    await screen.findByText('Le dépôt n’a pas pu être confirmé');
    await confirm();
    await screen.findByText('Votre dépôt a bien été enregistré');
    expect(initializeUpload).toHaveBeenCalledTimes(1);
    expect(uploadDepotFile).toHaveBeenCalledTimes(1);
    expect(completeUpload).toHaveBeenCalledTimes(2);
  });

  it('does not confirm a failed S3 upload and retries the same upload session', async () => {
    vi.mocked(uploadDepotFile).mockRejectedValueOnce(new Error('S3 unavailable'));
    renderPage();
    await confirm();
    await screen.findByText('Le dépôt n’a pas pu être confirmé');
    expect(completeUpload).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => expect(completeUpload).toHaveBeenCalledTimes(1));
    expect(initializeUpload).toHaveBeenCalledTimes(1);
    expect(uploadDepotFile).toHaveBeenCalledTimes(2);
  });
});
