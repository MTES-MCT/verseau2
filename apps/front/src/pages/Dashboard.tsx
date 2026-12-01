import { Link } from 'react-router';
import { type ControleLocationState } from './Controle';
import { getControleRoute } from '../routes';

import { Badge } from '@codegouvfr/react-dsfr/Badge';
import { Alert } from '@codegouvfr/react-dsfr/Alert';
import { Pagination } from '@codegouvfr/react-dsfr/Pagination';
import { Button } from '@codegouvfr/react-dsfr/Button';
import { Tooltip } from '@codegouvfr/react-dsfr/Tooltip';
import { canDownloadDepotXml, DepotStatus, type DepotDto } from '@lib/dossier';
import { formatDateTime } from '@lib/shared';
import { ApiError } from '../api/apiClient';
import { StatCard } from '../components/StatCard';
import { fr } from '@codegouvfr/react-dsfr';
import { usePagination } from '../hooks/usePagination';
import { useRapportAndXmlDownload } from '../hooks/useRapportAndXmlDownload';
import { getEtapeMetierNumber, getMessageForDepotEtapeMetier } from '../services/depot.service';
import { IndicateursTable } from '../components/IndicateursTable';
import { useDepots } from '../hooks/useDepots';
import { FixedHeightTable } from '../components/common/FixedHeightTable';
import './Dashboard.css';

const PAGE_SIZE = 5;

function getStatusBadge(depot: DepotDto) {
  switch (depot.status) {
    case DepotStatus.INTEGRE:
      return (
        <Badge severity="success" small>
          Intégré
        </Badge>
      );
    case DepotStatus.INTEGRE_PARTIELLEMENT:
      return (
        <Badge severity="success" small>
          Intégré partiellement
        </Badge>
      );
    case DepotStatus.REJETE:
      return (
        <Badge severity="error" small>
          Rejeté
        </Badge>
      );
    case DepotStatus.EN_COURS_DE_TRAITEMENT:
      return (
        <Badge severity="info" small>
          En cours de traitement
        </Badge>
      );
    default:
      return <Badge small>{depot.status}</Badge>;
  }
}

export function Dashboard() {
  const { data: depots = [], isLoading, isFetching, error, isExpertNational } = useDepots();

  const { downloadingDepotId, handleDownload, downloadingXmlId, handleDownloadXml, downloadError, setDownloadError } =
    useRapportAndXmlDownload(isExpertNational);
  const pageSize = isExpertNational ? 20 : PAGE_SIZE;

  const { currentPage, totalPages, paginatedData, getPageLinkProps } = usePagination(depots, pageSize, 1);

  const errorMessage = error
    ? error instanceof ApiError
      ? `Erreur ${error.status}: ${error.message}`
      : 'Une erreur est survenue lors du chargement des dépôts'
    : null;

  if (isLoading) {
    return (
      <div className="fr-container fr-py-6w">
        <p>Chargement des dépôts...</p>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="fr-container fr-py-6w">
        <Alert severity="error" title="Erreur" description={errorMessage} />
      </div>
    );
  }

  const tableData = paginatedData.map((depot: DepotDto) => {
    const canDownloadXml = depot.xmlDownloadAvailable ?? canDownloadDepotXml(depot.antivirusStatus);
    return [
      depot.numeroDepotVerseau1,
      depot.nomOriginalFichier,
      getStatusBadge(depot),
      `${getMessageForDepotEtapeMetier(depot.etapeMetier) ? `${getMessageForDepotEtapeMetier(depot.etapeMetier)} - ${getEtapeMetierNumber(depot.etapeMetier)}/4` : ''}`,
      formatDateTime(depot.createdAt),
      <div key={depot.id} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <Link
          to={getControleRoute(depot.id)}
          state={{ numeroDepotVerseau1: depot.numeroDepotVerseau1 } as ControleLocationState}
          className="fr-btn fr-btn--sm fr-btn--tertiary-no-outline"
        >
          Voir
        </Link>
        <Tooltip
          id={`xml-download-tooltip-${depot.id}`}
          title={canDownloadXml ? 'Télécharger le fichier XML' : 'XML indisponible : contrôle antivirus non validé'}
        >
          <span tabIndex={!canDownloadXml ? 0 : undefined} aria-describedby={`xml-download-tooltip-${depot.id}`}>
            <Button
              size="small"
              priority="tertiary no outline"
              iconId="ri-download-line"
              onClick={() => handleDownloadXml(depot.id, depot.nomOriginalFichier, canDownloadXml)}
              disabled={downloadingXmlId === depot.id || !canDownloadXml}
              aria-describedby={`xml-download-tooltip-${depot.id}`}
            >
              {downloadingXmlId === depot.id ? 'XML...' : 'XML'}
            </Button>
          </span>
        </Tooltip>
        {depot.rapportPath && (
          <Button
            size="small"
            priority="tertiary no outline"
            iconId="ri-download-line"
            onClick={() => handleDownload(depot.id)}
            disabled={downloadingDepotId === depot.id}
            title="Télécharger le rapport PDF"
          >
            {downloadingDepotId === depot.id ? 'Rapport...' : 'Rapport'}
          </Button>
        )}
      </div>,
    ];
  });

  return (
    <>
      <div>
        <div className="fr-grid-row fr-grid-row--gutters fr-mb-2w">
          <div className="fr-col-12 fr-col-md-4">
            <StatCard count={depots.length} label="Fichiers déposés" icon={fr.cx('ri-folder-2-line')} />
          </div>
          <div className="fr-col-12 fr-col-md-4">
            <StatCard
              count={depots.filter((depot: DepotDto) => depot.status === DepotStatus.EN_COURS_DE_TRAITEMENT).length}
              label="Fichiers en cours de traitement"
              icon={fr.cx('ri-hourglass-line')}
            />
          </div>
          <div className="fr-col-12 fr-col-md-4">
            <StatCard
              count={depots.filter((depot: DepotDto) => depot.status === DepotStatus.REJETE).length}
              label="Fichiers rejetés"
              icon={fr.cx('ri-prohibited-2-line')}
            />
          </div>
        </div>
      </div>

      <div className={fr.cx('fr-py-2w')}>
        {downloadError && (
          <div className="fr-mb-2w">
            <Alert
              severity="error"
              title="Erreur de téléchargement"
              description={downloadError}
              closable
              onClose={() => setDownloadError(null)}
            />
          </div>
        )}
        <h2 className="fr-h4 fr-mb-0">Suivi des bilans déposés</h2>
        {tableData.length > 0 ? (
          <FixedHeightTable
            caption="Liste des dépôts d'auto-surveillance"
            noCaption
            bordered
            headers={['Numéro de dépôt', 'Fichier', 'Statut', 'Étape', 'Déposé le', 'Actions']}
            data={tableData}
            isFetching={isFetching && !isLoading}
            pageSize={pageSize}
            rowHeight="two-lines"
            noScroll={false}
            className={`${fr.cx('fr-mb-1w')} dashboard-depots-table`}
          />
        ) : (
          'Aucun dépôt trouvé.'
        )}

        {totalPages > 1 && (
          <div className="fr-mt-4w">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Pagination
                count={totalPages}
                defaultPage={currentPage}
                getPageLinkProps={getPageLinkProps}
                showFirstLast={true}
              />
              <div className="fr-mb-2w fr-pt-1w" style={{ marginLeft: '1.5rem' }}>
                <p className="fr-text--sm">
                  Affichage de {(currentPage - 1) * pageSize + 1} à {Math.min(currentPage * pageSize, depots.length)}{' '}
                  sur {depots.length} entrée{depots.length > 1 ? 's' : ''}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      <hr></hr>

      <div className={fr.cx('fr-my-4w')}>
        <IndicateursTable />
      </div>
    </>
  );
}
