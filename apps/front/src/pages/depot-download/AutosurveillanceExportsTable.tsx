import { Alert } from '@codegouvfr/react-dsfr/Alert';
import { Badge } from '@codegouvfr/react-dsfr/Badge';
import { Button } from '@codegouvfr/react-dsfr/Button';
import { Pagination } from '@codegouvfr/react-dsfr/Pagination';
import { Table } from '@codegouvfr/react-dsfr/Table';
import { formatDate, formatDateTime } from '@lib/shared';
import { useState } from 'react';
import {
  exportErrorMessage,
  useAutosurveillanceExportDownload,
  useAutosurveillanceExports,
} from './useAutosurveillanceExport';

const PAGE_SIZE = 10;

const exportStatus = {
  pending: { label: 'En cours de préparation', severity: 'info' },
  ready: { label: 'Prêt', severity: 'success' },
  failed: { label: 'Échec', severity: 'error' },
} as const;

export function AutosurveillanceExportsTable({
  accountKey,
  isActive,
  latestExportId,
}: {
  accountKey: string;
  isActive: boolean;
  latestExportId?: string;
}) {
  const [page, setPage] = useState(1);
  const exports = useAutosurveillanceExports(accountKey, page, PAGE_SIZE, isActive, latestExportId);
  const download = useAutosurveillanceExportDownload();
  const result = exports.data;
  const totalPages = Math.ceil((result?.total ?? 0) / PAGE_SIZE);

  const rows = result?.data.map(({ exportId, libelle, dateDebutPeriode, dateFinPeriode, status, expiresAt }) => [
    libelle,
    `Du ${formatDate(dateDebutPeriode)} au ${formatDate(dateFinPeriode)}`,
    <Badge key={status} severity={exportStatus[status].severity} small>
      {exportStatus[status].label}
    </Badge>,
    formatDateTime(expiresAt),
    status === 'ready' ? (
      <Button
        key={exportId}
        type="button"
        size="small"
        priority="tertiary no outline"
        iconId="fr-icon-download-line"
        disabled={download.isPending || exports.isPlaceholderData}
        nativeButtonProps={{ 'aria-label': `Télécharger ${libelle}` }}
        onClick={() => download.mutate(exportId)}
      >
        {download.isPending && download.variables === exportId ? 'Téléchargement…' : 'Télécharger'}
      </Button>
    ) : (
      '—'
    ),
  ]);

  return (
    <>
      {exports.isPending && <p role="status">Chargement des demandes d’export…</p>}
      {exports.isError && (
        <>
          <Alert small severity="error" role="alert" description={exportErrorMessage(exports.error, 'list')} />
          <Button type="button" className="fr-mt-2w" onClick={() => void exports.refetch()}>
            Réessayer
          </Button>
        </>
      )}
      {!exports.isError && download.isError && (
        <Alert small severity="error" role="alert" description={exportErrorMessage(download.error, 'download')} />
      )}
      {!exports.isError && result && (
        <>
          {result.total === 0 && <p>Aucune demande d’export en cours de validité.</p>}
          {result.total > 0 && result.data.length === 0 && (
            <Button type="button" onClick={() => setPage(1)}>
              Revenir à la première page
            </Button>
          )}
          {result.data.length > 0 && (
            <div aria-busy={exports.isPlaceholderData}>
              <Table
                caption="Demandes d’export d’autosurveillance"
                headers={['Libellé', 'Période', 'État', 'Expire le', 'Action']}
                data={rows ?? []}
              />
              <p className="fr-text--sm" role="status">
                {(result.page - 1) * result.pageSize + 1} à {(result.page - 1) * result.pageSize + result.data.length}{' '}
                sur {result.total}
              </p>
            </div>
          )}
          {totalPages > 1 && (
            <Pagination
              count={totalPages}
              defaultPage={Math.min(page, totalPages)}
              getPageLinkProps={(pageNumber) => ({
                href: `#page-${pageNumber}`,
                onClick: (event) => {
                  event.preventDefault();
                  setPage(pageNumber);
                },
              })}
            />
          )}
        </>
      )}
    </>
  );
}
