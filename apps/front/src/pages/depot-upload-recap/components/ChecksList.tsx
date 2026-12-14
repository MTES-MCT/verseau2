import { fr } from '@codegouvfr/react-dsfr';
import type { DroitsDeDepotStatus } from '../../../hooks/useCheckDroitsDeDepot';
import '../../../../icons/fr-icon-loader-5-line.css';

type DroitsDeDepotIcon =
  'fr-icon-loader-5-line' | 'fr-icon-checkbox-circle-line' | 'fr-icon-close-circle-line' | 'fr-icon-warning-line';

type DroitsDeDepotColorClassName = 'fr-label--success' | 'fr-label--error' | undefined;

type ChecksListProps = {
  droitsDeDepotStatus: DroitsDeDepotStatus;
};

function getDroitsDeDepotDisplay(status: DroitsDeDepotStatus): {
  icon: DroitsDeDepotIcon;
  label: string;
  colorClassName: DroitsDeDepotColorClassName;
} {
  switch (status) {
    case 'loading':
      return {
        icon: 'fr-icon-loader-5-line',
        label: 'Vérification des droits de dépôt en cours…',
        colorClassName: undefined,
      };
    case 'authorized':
      return {
        icon: 'fr-icon-checkbox-circle-line',
        label: 'Droits de dépôt vérifiés',
        colorClassName: 'fr-label--success',
      };
    case 'unauthorized':
      return {
        icon: 'fr-icon-close-circle-line',
        label: 'Vous n’avez pas les droits nécessaires pour déposer ce fichier.',
        colorClassName: 'fr-label--error',
      };
    case 'flux_qualifie_interdit':
      return {
        icon: 'fr-icon-close-circle-line',
        label:
          "Droits de dépôt - vous n'avez pas les droits pour déposer un flux qualifié (StatutRsAnalyse/QualRsAnalyse)",
        colorClassName: 'fr-label--error',
      };
    case 'error':
      return {
        icon: 'fr-icon-warning-line',
        label: 'Droits de dépôt - vérification impossible',
        colorClassName: undefined,
      };
  }
}

export function ChecksList({ droitsDeDepotStatus }: ChecksListProps) {
  const droitsDeDepot = getDroitsDeDepotDisplay(droitsDeDepotStatus);

  return (
    <section>
      <h2 className="fr-h5 fr-mb-1w">Vérifications préalables</h2>
      <div className="fr-text-default--grey">
        <p className="fr-mb-1v">
          <span className={fr.cx('fr-icon-checkbox-circle-line', 'fr-label--success', 'fr-mr-1w')} aria-hidden="true" />
          Format XML reconnu
        </p>
        <p className="fr-mb-1v">
          <span
            className={`${fr.cx(droitsDeDepot.colorClassName, 'fr-mr-1w')} ${droitsDeDepot.icon}`}
            aria-hidden="true"
          />
          {droitsDeDepot.label}
        </p>
      </div>
    </section>
  );
}
