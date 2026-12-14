import { Link } from 'react-router';
import { Alert } from '@codegouvfr/react-dsfr/Alert';
import { Button } from '@codegouvfr/react-dsfr/Button';
import { formatDate } from '@lib/shared';
import { FileDropZone } from '../components/FileDropZone';
import { getControleRoute } from '../routes';
import { ChecksList } from './depot-upload-recap/components/ChecksList';
import { useDepotRecap } from './depot-upload-recap/useDepotRecap';
import './DepotUpload.css';

export function DepotUploadPage() {
  return (
    <div className="fr-pb-6w">
      <h1 className="fr-h3">Déposer un fichier</h1>
      <DepotForm />
    </div>
  );
}

function DepotForm() {
  const {
    file,
    selectFile,
    parsedData,
    parametreNames,
    analysis,
    uploadMutation,
    droitsDeDepotStatus,
    retryDroits,
    handleFinalize,
  } = useDepotRecap();
  const sender = parsedData?.scenario.emetteur;
  const reset = () => selectFile(null);

  if (uploadMutation.isSuccess) {
    return (
      <>
        <div role="status">
          <Alert
            severity="success"
            title="Votre dépôt a bien été enregistré"
            description="Les contrôles sont en cours. Vous pouvez suivre leur progression dans votre tableau de bord."
          />
          <p className="fr-my-3w" style={{ overflowWrap: 'anywhere' }}>
            <strong>{file?.name}</strong>
            <br />
            Dépôt n° {uploadMutation.data.id}
          </p>
        </div>
        <div className="fr-btns-group fr-btns-group--inline-sm fr-btns-group--center">
          <Link className="fr-btn" to={getControleRoute(uploadMutation.data.id)}>
            Consulter le dépôt
          </Link>
          <Button priority="secondary" onClick={reset}>
            Déposer un autre fichier
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="fr-text--lead">Transmettez vos données d’autosurveillance au format XML SANDRE.</p>
      <FileDropZone file={file} onSelect={selectFile} disabled={uploadMutation.isPending} />
      {!file && (
        <p className="fr-info-text fr-text--sm fr-mt-2w" style={{ justifyContent: 'center' }}>
          Vous pourrez vérifier les informations du fichier avant de confirmer son envoi.
        </p>
      )}
      <div aria-live="polite" className={file ? 'fr-card fr-p-3w fr-my-3w' : undefined}>
        {analysis?.type === 'progress' && (
          <>
            <p className="fr-mb-1w">
              <span id="file-analysis-label">Analyse du fichier en cours…</span>{' '}
              <span aria-hidden="true">{analysis.percent} %</span>
            </p>
            <div
              className="file-analysis-progress"
              role="progressbar"
              aria-labelledby="file-analysis-label"
              aria-valuenow={analysis.percent}
            >
              <div style={{ width: `${analysis.percent}%` }} />
            </div>
          </>
        )}
        {analysis?.type === 'error' && (
          <Alert
            severity="error"
            title="Impossible de lire ce fichier"
            description="Sélectionnez un fichier .xml valide correspondant au scénario FCT_ASSAIN version 3 ou 4."
          />
        )}
        {parsedData && (
          <>
            <h2 className="fr-h5 fr-mb-2w">Informations du fichier</h2>
            <div className="fr-grid-row fr-grid-row--gutters fr-mb-2w">
              <div className="fr-col-12 fr-col-md-5">
                <span className="fr-hint-text">Émetteur</span>
                <strong>{sender?.nomIntervenant || 'Non renseigné'}</strong>
                {sender?.cdIntervenant && ` (${sender.cdIntervenant})`}
              </div>
              <div className="fr-col-12 fr-col-md-4">
                <span className="fr-hint-text">Période de référence</span>
                <strong>
                  {formatDate(parsedData.scenario.dateDebutReference)}
                  {parsedData.scenario.dateFinReference && ` – ${formatDate(parsedData.scenario.dateFinReference)}`}
                </strong>
              </div>
              <div className="fr-col-12 fr-col-md-3">
                <span className="fr-hint-text">Nombre d’analyses</span>
                <strong>{parsedData.totalAnalyses.toLocaleString('fr-FR')}</strong>
              </div>
            </div>
            {parametreNames.length > 0 && (
              <details className="fr-mb-3w">
                <summary>Paramètres analysés ({parametreNames.length})</summary>
                <div className="fr-tags-group fr-mt-1w">
                  {parametreNames.map((name) => (
                    <span className="fr-tag fr-tag--sm" key={name}>
                      {name}
                    </span>
                  ))}
                </div>
              </details>
            )}
            <hr className="fr-pb-3w" />
            <ChecksList droitsDeDepotStatus={droitsDeDepotStatus} />
            {droitsDeDepotStatus === 'error' && (
              <div className="fr-mt-2w">
                <Button priority="secondary" onClick={retryDroits}>
                  Réessayer la vérification
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {uploadMutation.isPending && <p role="status">Envoi et confirmation du fichier en cours…</p>}
      {uploadMutation.isError && (
        <Alert
          className="fr-mb-3w"
          severity="error"
          title="Le dépôt n’a pas pu être confirmé"
          description="Réessayez sans sélectionner à nouveau le fichier. Si le fichier a déjà été envoyé, seule la confirmation sera relancée."
        />
      )}
      {file && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          {parsedData && (
            <Button
              className="fr-mb-2w"
              onClick={handleFinalize}
              disabled={uploadMutation.isPending || droitsDeDepotStatus !== 'authorized'}
            >
              Confirmer le dépôt
            </Button>
          )}
          <Button priority="tertiary no outline" onClick={reset} disabled={uploadMutation.isPending}>
            Annuler
          </Button>
        </div>
      )}
    </>
  );
}
