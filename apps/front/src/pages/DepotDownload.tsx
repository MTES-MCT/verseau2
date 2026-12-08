import { Alert } from '@codegouvfr/react-dsfr/Alert';
import { Button } from '@codegouvfr/react-dsfr/Button';
import { Checkbox } from '@codegouvfr/react-dsfr/Checkbox';
import { Input } from '@codegouvfr/react-dsfr/Input';
import { RadioButtons } from '@codegouvfr/react-dsfr/RadioButtons';
import { Tabs } from '@codegouvfr/react-dsfr/Tabs';
import { AutosurveillanceExportRequestSchema, MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES } from '@lib/dossier';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type RefObject, type SubmitEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ApiError } from '../api/apiClient';
import type { AutosurveillanceExportRequest } from '../api/autosurveillanceExport';
import { checkDroitsDeDepot } from '../api/depot';
import { fetchOuvrages, fetchSystemesCollecte } from '../api/mesures';
import {
  AutosurveillanceOuvrageSearch,
  type SelectedExportOuvrage,
} from '../components/business/AutosurveillanceOuvrageSearch';
import { useAuth } from '../hooks/useAuth';
import { AppRoutes } from '../routes';
import { AutosurveillanceExportsTable } from './depot-download/AutosurveillanceExportsTable';
import { exportErrorMessage, useAutosurveillanceExport } from './depot-download/useAutosurveillanceExport';

type ExportFields = Omit<AutosurveillanceExportRequest, 'requestId' | 'ouvrages'>;
type FieldErrors = Partial<Record<keyof ExportFields | 'ouvrages', string>>;

const initialFields: ExportFields = {
  libelle: '',
  dateDebutPeriode: '',
  dateFinPeriode: '',
  typeFlux: 'brut',
  autosurveillance: true,
  rsde: false,
};

const fieldMessages = {
  libelle: 'Saisissez un libellé de 1 à 120 caractères.',
  dateDebutPeriode: 'Saisissez une date de début valide.',
  dateFinPeriode: 'Saisissez une date de fin valide.',
  ouvrages: `Sélectionnez entre 1 et ${MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES} ouvrages autorisés.`,
  autosurveillance: 'Sélectionnez au moins un type de données.',
} satisfies FieldErrors;

const ouvrageTypes = { steu: 'STEU', scl: 'SCL' };
const qualificationNotAllowed = 'Votre compte ne permet pas de demander un flux qualifié pour ces ouvrages.';
const dataOptions = [
  ['autosurveillance', 'Autosurveillance'],
  ['rsde', 'Recherche des substances dangereuses dans les eaux (RSDE)'],
] as const;

const exportTabs = [
  { tabId: AppRoutes.DEPOT_DOWNLOAD, label: 'Demander un export' },
  { tabId: AppRoutes.DEPOT_EXPORTS, label: 'Mes exports' },
];

export function DepotDownloadPage() {
  const { authenticatedUser } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  if (!authenticatedUser) {
    return null;
  }
  const { cerbereId, itvCdn } = authenticatedUser.user;
  const accountKey = JSON.stringify([cerbereId, itvCdn]);
  const showExports = pathname === AppRoutes.DEPOT_EXPORTS;
  const selectedTab = showExports ? AppRoutes.DEPOT_EXPORTS : AppRoutes.DEPOT_DOWNLOAD;

  return (
    <div className="fr-container fr-py-6w">
      <h1 ref={heading} tabIndex={-1}>
        Télécharger des données d’autosurveillance
      </h1>
      <p>Les demandes d’export d’autosurveillance sont conservées pendant 7 jours.</p>
      <Tabs
        label="Exports d’autosurveillance"
        tabs={exportTabs}
        selectedTabId={selectedTab}
        onTabChange={(tabId) => {
          if (tabId !== selectedTab) {
            void navigate(tabId);
          }
        }}
      >
        <div hidden={showExports}>
          <DepotDownloadForm
            key={accountKey}
            accountKey={accountKey}
            isExpertNational={authenticatedUser.isExpertNational}
            isActive={!showExports}
            heading={heading}
          />
        </div>
        <div hidden={!showExports}>
          <AutosurveillanceExportsTable key={accountKey} accountKey={accountKey} isActive={showExports} />
        </div>
      </Tabs>
    </div>
  );
}

function DepotDownloadForm({
  accountKey,
  isExpertNational,
  isActive,
  heading,
}: {
  accountKey: string;
  isExpertNational: boolean;
  isActive: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { exportId, submit, status, download, startNewRequest } = useAutosurveillanceExport(accountKey, isActive);
  const [fields, setFields] = useState(() => {
    if (!import.meta.env.DEV) {
      return initialFields;
    }

    const year = new Date().getFullYear() - 1;
    return {
      ...initialFields,
      libelle: `Export de test ${year}`,
      dateDebutPeriode: `${year}-01-01`,
      dateFinPeriode: `${year}-12-31`,
    };
  });
  // An empty array records an explicit removal and must not restore the development default.
  const [selectedOuvrages, setSelectedOuvrages] = useState<SelectedExportOuvrage[] | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const lastAttempt = useRef<{ criteria: string; requestId: string }>(null);

  const developmentOuvrages = useQuery({
    queryKey: ['autosurveillance-export-development-ouvrages', accountKey],
    queryFn: async (): Promise<SelectedExportOuvrage[]> => {
      const [steu] = await fetchOuvrages();
      if (steu) {
        const { ouvrageDepollutionCode: codeSandre, ouvrageDepollutionNom: name } = steu;
        return [{ typeOuvrage: 'steu', codeSandre, label: name ? `${name} (${codeSandre})` : codeSandre }];
      }

      const [scl] = await fetchSystemesCollecte();
      if (scl) {
        const { systemeCollecteCode: codeSandre, systemeCollecteNom: name } = scl;
        return [{ typeOuvrage: 'scl', codeSandre, label: name ? `${name} (${codeSandre})` : codeSandre }];
      }

      return [];
    },
    enabled: isActive && import.meta.env.DEV && !exportId && selectedOuvrages === null,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const ouvrages = selectedOuvrages ?? developmentOuvrages.data ?? [];

  const steuCodes = ouvrages.filter(({ typeOuvrage }) => typeOuvrage === 'steu').map(({ codeSandre }) => codeSandre);
  const sclCodes = ouvrages.filter(({ typeOuvrage }) => typeOuvrage === 'scl').map(({ codeSandre }) => codeSandre);
  const rights = useQuery({
    queryKey: ['autosurveillance-export-droits-qualifie', accountKey, steuCodes, sclCodes],
    queryFn: () => checkDroitsDeDepot(steuCodes, sclCodes, true),
    enabled: isActive && !exportId && !isExpertNational && ouvrages.length > 0,
    networkMode: 'always',
    retry: false,
  });
  // AuthContext exposes the national role; the existing rights check covers bassin and the selected ouvrages.
  const qualifiedAllowed = isExpertNational || (!rights.isError && rights.data?.authorized === true);
  const qualifiedChecking = !isExpertNational && rights.isFetching;
  let fluxHint =
    'Le flux qualifié est réservé aux experts bassin et nationaux pour les ouvrages auxquels ils ont accès.';
  if (!isExpertNational && ouvrages.length === 0) {
    fluxHint = 'Sélectionnez d’abord un ouvrage pour vérifier vos droits au flux qualifié.';
  } else if (qualifiedChecking) {
    fluxHint = 'Vérification des droits au flux qualifié…';
  } else if (rights.isError && !isExpertNational) {
    fluxHint = 'Impossible de vérifier vos droits au flux qualifié.';
  } else if (!qualifiedAllowed) {
    fluxHint = qualificationNotAllowed;
  }

  const updateField = <K extends keyof ExportFields>(field: K, value: ExportFields[K]) => {
    setFields((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({
      ...current,
      [field]: undefined,
      ...(field === 'dateDebutPeriode' && { dateFinPeriode: undefined }),
      ...(field === 'rsde' && { autosurveillance: undefined }),
    }));
    submit.reset();
  };

  const updateOuvrages = (next: SelectedExportOuvrage[]) => {
    setSelectedOuvrages(next);
    setErrors((current) => ({ ...current, ouvrages: undefined, typeFlux: undefined }));
    submit.reset();
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submit.isPending || exportId || (fields.typeFlux === 'qualifie' && qualifiedChecking)) {
      return;
    }

    const criteria = {
      ...fields,
      libelle: fields.libelle.trim(),
      ouvrages: ouvrages
        .map(({ typeOuvrage, codeSandre }) => ({ typeOuvrage, codeSandre }))
        .sort((a, b) => a.typeOuvrage.localeCompare(b.typeOuvrage) || a.codeSandre.localeCompare(b.codeSandre)),
    };
    const serialized = JSON.stringify(criteria);
    const requestId =
      lastAttempt.current?.criteria === serialized ? lastAttempt.current.requestId : crypto.randomUUID();
    const result = AutosurveillanceExportRequestSchema.safeParse({ ...criteria, requestId });
    const nextErrors: FieldErrors = {};
    if (!result.success) {
      for (const issue of result.error.issues) {
        const [field] = issue.path;
        if (typeof field === 'string' && Object.hasOwn(fieldMessages, field)) {
          const key = field as keyof typeof fieldMessages;
          nextErrors[key] ??= issue.code === 'custom' ? issue.message : fieldMessages[key];
        }
      }
    }
    if (fields.typeFlux === 'qualifie' && !qualifiedAllowed) {
      nextErrors.typeFlux = fluxHint;
    }
    setErrors(nextErrors);
    if (result.success && !nextErrors.typeFlux) {
      lastAttempt.current = { criteria: serialized, requestId };
      submit.mutate(result.data);
    }
  };

  const isPending = !status.isError && (status.isPending || status.data === 'pending');
  const statusNotFound = status.error instanceof ApiError && status.error.status === 404;

  return (
    <div className="fr-grid-row">
      <div className="fr-col-12">
        {exportId ? (
          <section aria-labelledby="export-status-heading">
            <h2 id="export-status-heading" className="fr-h4">
              Suivi de la demande
            </h2>
            <div role="status">
              {(status.isFetching || isPending) && <p>Votre fichier est en cours de préparation…</p>}
              {!status.isError && status.data === 'ready' && (
                <Alert small severity="success" description="Votre fichier est prêt à être téléchargé." />
              )}
            </div>
            {!status.isFetching && status.isError && (
              <>
                <Alert small severity="error" role="alert" description={exportErrorMessage(status.error, 'status')} />
                {!statusNotFound && (
                  <Button className="fr-mt-2w fr-mr-2w" onClick={() => void status.refetch()}>
                    Vérifier à nouveau l’état de la demande
                  </Button>
                )}
              </>
            )}
            {!status.isError && status.data === 'failed' && (
              <Alert small severity="error" role="alert" description="La préparation du fichier a échoué." />
            )}
            {!status.isError && status.data === 'ready' && (
              <>
                {download.isError && (
                  <Alert
                    small
                    severity="error"
                    role="alert"
                    className="fr-mt-2w"
                    description={exportErrorMessage(download.error, 'download')}
                  />
                )}
                <Button
                  className="fr-mt-2w fr-mr-2w"
                  iconId="fr-icon-download-line"
                  disabled={download.isPending}
                  onClick={() => download.mutate(exportId)}
                >
                  {download.isPending ? 'Téléchargement en cours…' : 'Télécharger le fichier'}
                </Button>
              </>
            )}
            {!status.isFetching && !isPending && (
              <Button
                className="fr-mt-2w"
                priority="secondary"
                disabled={download.isPending}
                onClick={() => {
                  startNewRequest();
                  lastAttempt.current = null;
                  heading.current?.focus();
                }}
              >
                Nouvelle demande
              </Button>
            )}
          </section>
        ) : (
          <form noValidate onSubmit={handleSubmit}>
            <p className="fr-hint-text">
              Renseignez le libellé et les dates, puis sélectionnez les ouvrages et les données à inclure.
            </p>
            {Object.values(errors).some(Boolean) && (
              <Alert
                small
                severity="error"
                role="alert"
                className="fr-mb-2w"
                description="Vérifiez les champs signalés avant d’envoyer la demande."
              />
            )}
            <Input
              label="Libellé de la demande"
              hintText="De 1 à 120 caractères."
              disabled={submit.isPending}
              state={errors.libelle ? 'error' : 'default'}
              stateRelatedMessage={errors.libelle}
              nativeInputProps={{
                required: true,
                value: fields.libelle,
                'aria-invalid': Boolean(errors.libelle),
                onChange: ({ target }) => updateField('libelle', target.value),
              }}
            />
            <div className="fr-grid-row fr-grid-row--gutters fr-mb-2w">
              {(
                [
                  ['dateDebutPeriode', 'Date de début'],
                  ['dateFinPeriode', 'Date de fin'],
                ] as const
              ).map(([field, label]) => (
                <div className="fr-col-12 fr-col-sm-6" key={field}>
                  <Input
                    label={label}
                    disabled={submit.isPending}
                    state={errors[field] ? 'error' : 'default'}
                    stateRelatedMessage={errors[field]}
                    nativeInputProps={{
                      type: 'date',
                      required: true,
                      value: fields[field],
                      'aria-invalid': Boolean(errors[field]),
                      onChange: ({ target }) => updateField(field, target.value),
                    }}
                  />
                </div>
              ))}
            </div>
            <fieldset
              className="fr-fieldset fr-mb-3w"
              aria-describedby={errors.ouvrages ? 'export-ouvrages-error' : undefined}
            >
              <legend className="fr-fieldset__legend">
                Ouvrages
                <span className="fr-hint-text">Ajoutez de 1 à {MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES} ouvrages.</span>
              </legend>
              <div className="fr-fieldset__element">
                <AutosurveillanceOuvrageSearch
                  accountKey={accountKey}
                  selected={ouvrages}
                  onAdd={(ouvrage) => updateOuvrages([...ouvrages, ouvrage])}
                  disabled={submit.isPending || ouvrages.length >= MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES}
                />
                {errors.ouvrages && (
                  <p className="fr-message fr-message--error fr-mt-2w" id="export-ouvrages-error">
                    {errors.ouvrages}
                  </p>
                )}
                <p className="fr-mt-2w fr-mb-1w" role="status">
                  Ouvrages sélectionnés : {ouvrages.length} / {MAX_AUTOSURVEILLANCE_EXPORT_OUVRAGES}
                </p>
                {ouvrages.length > 0 && (
                  <ul>
                    {ouvrages.map(({ typeOuvrage, codeSandre, label }) => (
                      <li key={`${typeOuvrage}:${codeSandre}`}>
                        {label} — {ouvrageTypes[typeOuvrage]}{' '}
                        <Button
                          type="button"
                          size="small"
                          priority="tertiary no outline"
                          disabled={submit.isPending}
                          nativeButtonProps={{ 'aria-label': `Retirer ${label} (${ouvrageTypes[typeOuvrage]})` }}
                          onClick={() =>
                            updateOuvrages(
                              ouvrages.filter(
                                (item) => item.typeOuvrage !== typeOuvrage || item.codeSandre !== codeSandre,
                              ),
                            )
                          }
                        >
                          Retirer
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </fieldset>
            <RadioButtons
              legend="Type de flux"
              name="typeFlux"
              hintText={fluxHint}
              disabled={submit.isPending}
              state={errors.typeFlux ? 'error' : 'default'}
              stateRelatedMessage={errors.typeFlux}
              options={[
                {
                  label: 'Brut',
                  nativeInputProps: {
                    checked: fields.typeFlux === 'brut',
                    onChange: () => updateField('typeFlux', 'brut'),
                  },
                },
                {
                  label: 'Qualifié',
                  nativeInputProps: {
                    checked: fields.typeFlux === 'qualifie',
                    disabled: qualifiedChecking || !qualifiedAllowed,
                    onChange: () => updateField('typeFlux', 'qualifie'),
                  },
                },
              ]}
            />
            {rights.isError && !qualifiedChecking && !isExpertNational && ouvrages.length > 0 && (
              <Button
                type="button"
                size="small"
                priority="secondary"
                className="fr-mb-2w"
                disabled={submit.isPending}
                onClick={() => void rights.refetch()}
              >
                Vérifier à nouveau les droits au flux qualifié
              </Button>
            )}
            <Checkbox
              legend="Types de données"
              hintText="Sélectionnez au moins un type de données."
              disabled={submit.isPending}
              state={errors.autosurveillance ? 'error' : 'default'}
              stateRelatedMessage={errors.autosurveillance}
              options={dataOptions.map(([field, label]) => ({
                label,
                nativeInputProps: {
                  checked: fields[field],
                  onChange: ({ target }) => updateField(field, target.checked),
                },
              }))}
            />
            {submit.isError && (
              <Alert
                small
                severity="error"
                role="alert"
                className="fr-mb-2w"
                description={exportErrorMessage(submit.error, 'submit')}
              />
            )}
            <Button type="submit" disabled={submit.isPending || (fields.typeFlux === 'qualifie' && qualifiedChecking)}>
              {submit.isPending ? 'Envoi de la demande…' : 'Demander le fichier'}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
