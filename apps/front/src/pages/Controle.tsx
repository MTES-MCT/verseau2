import { Fragment, useMemo, useState, type ReactElement } from 'react';
import { useParams, Link, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Alert } from '@codegouvfr/react-dsfr/Alert';
import { fetchControles, fetchControlesSandre, fetchMasa } from '../api/depot';
import { ApiError } from '../api/apiClient';
import { ControleGroup } from '../components/ControleGroup';
import { mapControlesV1ToView, mapSandreControlesToView } from './controleMapper';
import { fr } from '@codegouvfr/react-dsfr';
import { ControleSandreGroup } from '../components/ControleGroupSandre';
import { MasaIntegrationStatus } from '../components/MasaIntegrationStatus';
import { ClickableStatCard } from '../components/ClickableStatCard';
import type { ControleFilterSet, ControleFilterType } from '../types/controle.types';
import { ControleName, DepotStatus } from '@lib/dossier';
import { useControleStatistics } from '../hooks/useControleStatistics';
import { useDepotStatus } from '../hooks/useDepotStatus';
import {
  defaultActiveControleFilters,
  filterControlesByActiveFilters,
  filterSandreControlesByActiveFilters,
  getMasaStatistics,
  getSandreStatistics,
  matchesMasaFilters,
} from '../helper/controleFilterHelper';

export type ControleLocationState = {
  numeroDepotVerseau1?: string;
};

const PFAS_CONTROLE_NAMES = new Set<ControleName>([
  ControleName.CTL201,
  ControleName.CTL202,
  ControleName.CTL203,
  ControleName.CTL204,
  ControleName.CTL205,
  ControleName.CTL207,
  ControleName.CTL208,
  ControleName.CTL209,
  ControleName.CTL210,
]);

export function ControlePage() {
  const { depotId } = useParams<{ depotId: string }>();
  const location = useLocation();
  const state: ControleLocationState = location.state;
  const numeroDepot = state?.numeroDepotVerseau1 || depotId;
  const { data: depot, isLoading: isDepotStatusLoading } = useDepotStatus(depotId);
  const isRejected = depot?.status === DepotStatus.REJETE;
  let rejectionMessage = 'Le fichier de ce dépôt n’a pas pu être intégré.';
  if (depot?.antivirusTechnicalFailure) {
    rejectionMessage =
      "Le dépôt a été rejeté car le contrôle antivirus n'a pas pu être effectué. Veuillez réessayer ultérieurement.";
  } else if (depot?.antivirusThreatDetected) {
    rejectionMessage = 'Le dépôt a été rejeté car le contrôle antivirus a détecté une menace dans le fichier.';
  } else if (depot?.antivirusRejected) {
    rejectionMessage = 'Le fichier a été refusé par le contrôle antivirus.';
  }

  const [activeFilters, setActiveFilters] = useState<ControleFilterSet>(() => new Set(defaultActiveControleFilters));
  const {
    data: controles = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ['controles', depotId],
    queryFn: () => fetchControles(depotId!),
    enabled: Boolean(depotId),
    retry: false,
  });

  const { data: sandreControles = [] } = useQuery({
    queryKey: ['controles-sandre', depotId],
    queryFn: () => fetchControlesSandre(depotId!),
    enabled: Boolean(depotId),
    retry: false,
  });

  const { data: masa = null } = useQuery({
    queryKey: ['masa', depotId],
    queryFn: () => fetchMasa(depotId!),
    enabled: Boolean(depotId),
    retry: false,
  });

  const controlesMapped = useMemo(() => mapControlesV1ToView(controles), [controles]);
  const controlesV1 = useMemo(
    () => controlesMapped.filter((controle) => !PFAS_CONTROLE_NAMES.has(controle.name)),
    [controlesMapped],
  );
  const controlesPfas = useMemo(
    () => controlesMapped.filter((controle) => PFAS_CONTROLE_NAMES.has(controle.name)),
    [controlesMapped],
  );
  const sandreControlesMapped = useMemo(() => mapSandreControlesToView(sandreControles), [sandreControles]);
  const roseauStatistics = useControleStatistics(controlesV1);
  const pfasStatistics = useControleStatistics(controlesPfas);
  const sandreStatistics = useMemo(() => getSandreStatistics(sandreControlesMapped), [sandreControlesMapped]);
  const masaStatistics = useMemo(() => getMasaStatistics(masa), [masa]);
  const hasVisibleRoseauRows = filterControlesByActiveFilters(controlesV1, activeFilters).length > 0;
  const hasVisiblePfasRows = filterControlesByActiveFilters(controlesPfas, activeFilters).length > 0;
  const hasVisibleSandreRows = filterSandreControlesByActiveFilters(sandreControlesMapped, activeFilters).length > 0;
  const hasVisibleMasaRow = masa === null ? !isRejected : matchesMasaFilters(masa, activeFilters);
  const hasAnyResult = controlesMapped.length > 0 || sandreControlesMapped.length > 0 || masa !== null;

  const visibleSections: ReactElement[] = [];

  if (hasVisibleRoseauRows) {
    visibleSections.push(
      <ControleGroup
        title="Contrôles métiers, référentiels et de cohérence des données (ROSEAU)"
        controles={controlesV1}
        activeFilters={activeFilters}
      />,
    );
  }

  if (hasVisiblePfasRows) {
    visibleSections.push(
      <ControleGroup title="Contrôles PFAS" controles={controlesPfas} activeFilters={activeFilters} />,
    );
  }

  if (hasVisibleSandreRows) {
    visibleSections.push(
      <ControleSandreGroup title="Contrôles SANDRE" controles={sandreControlesMapped} activeFilters={activeFilters} />,
    );
  }

  if (hasVisibleMasaRow) {
    visibleSections.push(
      <MasaIntegrationStatus title="Intégration des données" masa={masa} activeFilters={activeFilters} />,
    );
  }

  const totalSuccessCount =
    roseauStatistics.successCount +
    pfasStatistics.successCount +
    sandreStatistics.successCount +
    masaStatistics.successCount;
  const totalWarningCount =
    roseauStatistics.warningCount +
    pfasStatistics.warningCount +
    sandreStatistics.warningCount +
    masaStatistics.warningCount;
  const totalErrorCount =
    roseauStatistics.errorCount + pfasStatistics.errorCount + sandreStatistics.errorCount + masaStatistics.errorCount;
  const totalInformationCount = roseauStatistics.informationCount + pfasStatistics.informationCount;

  const toggleFilter = (filter: ControleFilterType) => {
    setActiveFilters((previousFilters) => {
      const nextFilters = new Set(previousFilters);

      if (nextFilters.has(filter)) {
        nextFilters.delete(filter);
      } else {
        nextFilters.add(filter);
      }

      return nextFilters;
    });
  };

  const errorMessage = error
    ? error instanceof ApiError
      ? `Erreur ${error.status}: ${error.message}`
      : 'Une erreur est survenue lors du chargement des contrôles'
    : null;

  if (isLoading || (isDepotStatusLoading && !hasAnyResult && !errorMessage)) {
    return (
      <div className="fr-container fr-py-6w">
        <p>Chargement des contrôles...</p>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="fr-py-6w">
        <Link to="/" className="fr-link fr-mb-2w" style={{ display: 'inline-block' }}>
          ← Retour au dashboard
        </Link>
        {errorMessage && <Alert severity="error" title="Erreur" description={errorMessage} />}
      </div>
    );
  }

  return (
    <div className="fr-pb-6w">
      <div className="fr-grid-row fr-grid-row--gutters fr-mb-4w">
        <div className="fr-col-12">
          <h1>Résultats des contrôles</h1>
          <p className={fr.cx('fr-text--lead')}>
            Dépôt : <span className="fr-badge fr-badge--info fr-badge--no-icon">{numeroDepot}</span>
          </p>
        </div>
      </div>

      {isRejected && (
        <Alert severity="error" title="Dépôt rejeté" description={rejectionMessage} className="fr-mb-4w" />
      )}

      {hasAnyResult && (
        <div className="fr-grid-row fr-grid-row--gutters fr-mb-2w">
          <ClickableStatCard
            count={totalSuccessCount}
            label="Succès"
            icon="fr-icon-checkbox-circle-fill"
            color="var(--text-default-success)"
            onClick={() => toggleFilter('success')}
            isActive={activeFilters.has('success')}
          />
          <ClickableStatCard
            count={totalWarningCount}
            label="Avertissement"
            icon="fr-icon-warning-fill"
            color="var(--text-default-warning)"
            onClick={() => toggleFilter('warning')}
            isActive={activeFilters.has('warning')}
          />
          <ClickableStatCard
            count={totalErrorCount}
            label="Erreur"
            icon="fr-icon-error-fill"
            color="var(--text-default-error)"
            onClick={() => toggleFilter('error')}
            isActive={activeFilters.has('error')}
          />
          <ClickableStatCard
            count={totalInformationCount}
            label="Information"
            icon="fr-icon-information-fill"
            color="var(--text-default-info)"
            onClick={() => toggleFilter('information')}
            isActive={activeFilters.has('information')}
          />
        </div>
      )}
      {visibleSections.length === 0 && hasAnyResult ? (
        <Alert
          severity="info"
          title="Aucun contrôle trouvé"
          description="Modifier la sélection des filtres pour afficher les résultats des contrôles."
        />
      ) : null}
      {visibleSections.map((section, index) => (
        <Fragment key={index}>
          {index > 0 && <hr className="fr-separator-6v" />}
          <div
            className={fr.cx(index > 0 && 'fr-pt-4w', index === visibleSections.length - 1 ? 'fr-mb-4w' : 'fr-pb-4w')}
          >
            {section}
          </div>
        </Fragment>
      ))}

      {!hasAnyResult && !isRejected && (
        <Alert
          severity="info"
          title="Aucun contrôle trouvé"
          description="Aucun contrôle n'a été trouvé pour ce dépôt."
          data-testid={'no-controls-alert'}
        />
      )}
    </div>
  );
}
