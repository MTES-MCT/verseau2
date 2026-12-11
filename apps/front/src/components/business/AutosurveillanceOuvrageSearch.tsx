import { useQuery } from '@tanstack/react-query';
import { Button } from '@codegouvfr/react-dsfr/Button';
import { Select } from '@codegouvfr/react-dsfr/Select';
import { NO_AUTHORIZED_OUVRAGES } from '@lib/shared';
import { useEffect, useState } from 'react';
import { ApiError } from '../../api/apiClient';
import type { AutosurveillanceExportRequest } from '../../api/autosurveillanceExport';
import { searchOuvrages, searchSystemesCollecte } from '../../api/mesures';
import { SelectAutocomplete, type AutocompleteOption } from '../SelectAutocomplete';

export type SelectedExportOuvrage = AutosurveillanceExportRequest['ouvrages'][number] & { label: string };

interface AutosurveillanceOuvrageSearchProps {
  accountKey: string;
  selected: SelectedExportOuvrage[];
  onAdd: (ouvrage: SelectedExportOuvrage) => void;
  disabled: boolean;
}

const optionFor = (code: string, name: string | null): AutocompleteOption => ({
  value: code,
  label: name ? `${name} (${code})` : code,
});

export function AutosurveillanceOuvrageSearch({
  accountKey,
  selected,
  onAdd,
  disabled,
}: AutosurveillanceOuvrageSearchProps) {
  const [typeOuvrage, setTypeOuvrage] = useState<SelectedExportOuvrage['typeOuvrage']>('steu');
  const [choice, setChoice] = useState<AutocompleteOption | null>(null);
  const [search, setSearch] = useState('');
  const term = choice?.label === search ? '' : search.trim();
  const [debouncedTerm, setDebouncedTerm] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedTerm(term), 300);
    return () => window.clearTimeout(timer);
  }, [term]);

  const query = useQuery({
    queryKey: ['autosurveillance-export-ouvrages', accountKey, typeOuvrage, debouncedTerm],
    queryFn: async () => {
      if (typeOuvrage === 'steu') {
        return (await searchOuvrages(debouncedTerm)).map(({ ouvrageDepollutionCode, ouvrageDepollutionNom }) =>
          optionFor(ouvrageDepollutionCode, ouvrageDepollutionNom),
        );
      }
      return (await searchSystemesCollecte(debouncedTerm)).map(({ systemeCollecteCode, systemeCollecteNom }) =>
        optionFor(systemeCollecteCode, systemeCollecteNom),
      );
    },
    enabled: !disabled && term.length >= 2 && term === debouncedTerm,
    retry: false,
    networkMode: 'always',
  });

  const matches = term.length >= 2 && term === debouncedTerm ? query.data : undefined;
  const available = (matches ?? []).filter(
    ({ value }) => !selected.some((ouvrage) => ouvrage.typeOuvrage === typeOuvrage && ouvrage.codeSandre === value),
  );
  const options = choice && !available.some(({ value }) => value === choice.value) ? [choice, ...available] : available;
  const isSearching = term.length >= 2 && (term !== debouncedTerm || query.isFetching);
  const currentError = term === debouncedTerm && term.length >= 2 && !isSearching ? query.error : null;
  const noAccess = currentError instanceof ApiError && currentError.code === NO_AUTHORIZED_OUVRAGES;
  const accessDenied = currentError instanceof ApiError && currentError.status === 403;
  let searchError: string | undefined;
  let message: string | undefined;
  if (isSearching) {
    message = 'Recherche en cours…';
  } else if (noAccess) {
    message = 'Vous n’avez accès à aucun ouvrage pour cette recherche.';
  } else if (accessDenied) {
    searchError = 'Votre compte ne permet pas de rechercher des ouvrages.';
  } else if (currentError) {
    searchError = 'La recherche a échoué. Réessayez.';
  } else if (matches && available.length === 0) {
    message =
      matches.length > 0 ? 'Les ouvrages trouvés sont déjà ajoutés.' : 'Aucun ouvrage ne correspond à la recherche.';
  }

  return (
    <>
      <Select
        label="Type d’ouvrage"
        disabled={disabled}
        nativeSelectProps={{
          value: typeOuvrage,
          onChange: ({ target }) => {
            setTypeOuvrage(target.value === 'scl' ? 'scl' : 'steu');
            setChoice(null);
            setSearch('');
          },
        }}
      >
        <option value="steu">Station de traitement des eaux usées (STEU)</option>
        <option value="scl">Système de collecte (SCL)</option>
      </Select>
      <SelectAutocomplete
        key={typeOuvrage}
        label="Rechercher un ouvrage"
        hintText="Saisissez au moins 2 caractères du nom ou du code Sandre."
        disabled={disabled}
        value={choice?.value}
        options={options}
        onChange={(value) => setChoice(options.find((option) => option.value === value) ?? null)}
        onInputChange={(input) => {
          setSearch(input);
          setChoice((previous) => (previous?.label === input ? previous : null));
        }}
        clientSideFilter={false}
        isFetching={isSearching}
        state={searchError ? 'error' : 'default'}
        stateRelatedMessage={searchError}
      />
      <div role="status" className="fr-mt-1w">
        {message}
      </div>
      {searchError && !accessDenied && (
        <Button
          type="button"
          size="small"
          priority="tertiary"
          className="fr-mt-1w"
          onClick={() => void query.refetch()}
        >
          Réessayer la recherche
        </Button>
      )}
      <Button
        type="button"
        size="small"
        priority="secondary"
        className="fr-mt-2w"
        disabled={disabled || !choice || term.length > 0}
        onClick={() => {
          if (choice) {
            onAdd({ typeOuvrage, codeSandre: choice.value, label: choice.label });
            setChoice(null);
            setSearch('');
          }
        }}
      >
        Ajouter l’ouvrage
      </Button>
    </>
  );
}
