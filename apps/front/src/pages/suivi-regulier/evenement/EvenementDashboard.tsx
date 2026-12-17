import { useMemo, useState, type ChangeEvent } from 'react';
import type { EvenementSteuDto, EvenementSclDto, EvenementSteuSortByValue, TypePointMesureValue } from '@lib/dossier';
import { CURRENT_EVENEMENT_YEAR, FIRST_EVENEMENT_YEAR } from '@lib/dossier';
import { Notice } from '@codegouvfr/react-dsfr/Notice';
import { Alert } from '@codegouvfr/react-dsfr/Alert';
import { Pagination } from '@codegouvfr/react-dsfr/Pagination';
import { RadioButtons } from '@codegouvfr/react-dsfr/RadioButtons';
import { Select } from '@codegouvfr/react-dsfr/Select';
import { Button } from '@codegouvfr/react-dsfr/Button';
import { useEvenementSteu, useEvenementScl, useEvenementTypes } from '../../../hooks/useEvenement';
import { useEvenementFilters } from '../../../hooks/useEvenementFilters';
import { renderPrisEnCompteBadge } from '../../../helper/evenementTableData';
import { SelectAutocomplete, type AutocompleteOption } from '../../../components/SelectAutocomplete';
import { usePointsMesure } from '../../../hooks/usePointsMesure';
import { formatDate, getPreviousSunday } from '@lib/shared';
import { fr } from '@codegouvfr/react-dsfr';
import { SortableHeader } from '../../../components/SortableHeader';
import { useAsyncOuvragesSearch } from '../../../hooks/useAsyncOuvragesSearch';
import { useAsyncSystemesCollecteSearch } from '../../../hooks/useAsyncSystemesCollecteSearch';
import { TableLoader } from '../../../components/common/TableLoader';
import { buildPointMesureLabel } from '../../../helper/pointMesureLabel';
import { useCsvExportDownload } from '../../../hooks/useCsvExportDownload';
import { downloadEvenementSclExport, downloadEvenementSteuExport } from '../../../api/evenement';
import { FixedHeightTable } from '../../../components/common/FixedHeightTable';

export const EvenementDashboard = () => {
  const { filters, updateFilter, page, setPage } = useEvenementFilters();
  const pageSize = 10;
  const [ouvrageSearch, setOuvrageSearch] = useState('');
  const [sclSearch, setSclSearch] = useState('');
  const isScl = filters.mode === 'scl';

  const { data: types } = useEvenementTypes();
  const pointsMesureOuvrageType = isScl ? 'scl' : 'steu';
  const pointsMesureOuvrageCode = isScl ? filters.systemeCollecteCode || null : null;
  const { data: pmos = [] } = usePointsMesure(
    pointsMesureOuvrageType,
    pointsMesureOuvrageCode,
    filters.typePointMesure,
  );
  const { data: ouvrages = [], isLoading: ouvragesLoading } = useAsyncOuvragesSearch(ouvrageSearch);
  const { data: systemesCollecte = [], isLoading: systemesCollecteLoading } = useAsyncSystemesCollecteSearch(sclSearch);
  const { data: selectedStations = [] } = useAsyncOuvragesSearch(isScl ? '' : filters.ouvrageDepollutionCode);
  const { data: selectedSystemesCollecte = [] } = useAsyncSystemesCollecteSearch(
    isScl ? filters.systemeCollecteCode : '',
  );

  const yearOptions = useMemo(
    () =>
      [CURRENT_EVENEMENT_YEAR, CURRENT_EVENEMENT_YEAR - 1]
        .filter((year, index, years) => year >= FIRST_EVENEMENT_YEAR && years.indexOf(year) === index)
        .map((year) => year.toString()),
    [],
  );

  const ouvragesOptions: AutocompleteOption[] = isScl
    ? systemesCollecte.map((s) => ({
        value: s.systemeCollecteCode,
        label: s.systemeCollecteNom ?? s.systemeCollecteCode,
      }))
    : ouvrages.map((o) => ({
        value: o.ouvrageDepollutionCode,
        label: o.ouvrageDepollutionNom ?? o.ouvrageDepollutionCode,
      }));

  const ouvragesLoadingCurrent = isScl ? systemesCollecteLoading : ouvragesLoading;
  const currentOuvrageValue = isScl ? filters.systemeCollecteCode : filters.ouvrageDepollutionCode;
  if (currentOuvrageValue && !ouvragesOptions.some((option) => option.value === currentOuvrageValue)) {
    const selectedOuvrageName = isScl
      ? selectedSystemesCollecte.find((s) => s.systemeCollecteCode === currentOuvrageValue)?.systemeCollecteNom
      : selectedStations.find((o) => o.ouvrageDepollutionCode === currentOuvrageValue)?.ouvrageDepollutionNom;
    ouvragesOptions.push({ value: currentOuvrageValue, label: selectedOuvrageName || currentOuvrageValue });
  }
  const hasOuvrageSelected = !!currentOuvrageValue;
  const pointMesureOptions: AutocompleteOption[] = pmos.map((p) => ({
    value: p.pointMesureId.toString(),
    label: buildPointMesureLabel(p),
  }));

  const handleOuvrageChange = (value: string | null) => {
    const newVal = value ?? '';
    if (isScl) {
      setSclSearch(newVal);
      updateFilter({ systemeCollecteCode: newVal, pointMesureId: '', typePointMesure: 'tous' });
    } else {
      setOuvrageSearch(newVal);
      updateFilter({ ouvrageDepollutionCode: newVal, pointMesureId: '', typePointMesure: 'tous' });
    }
  };

  const handlePointMesureChange = (value: string | null) => {
    const newVal = value ?? '';
    updateFilter({ pointMesureId: newVal });
  };

  const handleTypePointMesureChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const newVal = e.target.value as TypePointMesureValue;
    updateFilter({ typePointMesure: newVal, pointMesureId: '' });
  };

  const handleModeChange = (mode: 'steu' | 'scl') => {
    setOuvrageSearch('');
    setSclSearch('');
    updateFilter({ mode });
  };

  const steuQuery = {
    page,
    pageSize,
    year: filters.year,
    ...(filters.typeEvenementCode ? { typeEvenementCode: filters.typeEvenementCode } : {}),
    ...(filters.ouvrageDepollutionCode ? { ouvrageDepollutionCode: filters.ouvrageDepollutionCode } : {}),
    ...(filters.sortBy ? { sortBy: filters.sortBy as EvenementSteuSortByValue } : {}),
    ...(filters.sortOrder ? { sortOrder: filters.sortOrder } : {}),
  };

  const sclQuery = {
    page,
    pageSize,
    year: filters.year,
    ...(filters.typeEvenementCode ? { typeEvenementCode: filters.typeEvenementCode } : {}),
    ...(filters.systemeCollecteCode ? { systemeCollecteCode: filters.systemeCollecteCode } : {}),
    ...(filters.pointMesureId ? { pointMesureId: Number(filters.pointMesureId) } : {}),
    ...(filters.sortBy ? { sortBy: filters.sortBy } : {}),
    ...(filters.sortOrder ? { sortOrder: filters.sortOrder } : {}),
  };

  const {
    data: steuData,
    isLoading: steuLoading,
    isFetching: steuFetching,
  } = useEvenementSteu(steuQuery, filters.mode === 'steu' && hasOuvrageSelected);
  const {
    data: sclData,
    isLoading: sclLoading,
    isFetching: sclFetching,
  } = useEvenementScl(sclQuery, filters.mode === 'scl' && hasOuvrageSelected);

  const data = filters.mode === 'steu' ? steuData : sclData;
  const isLoading = filters.mode === 'steu' ? steuLoading : sclLoading;
  const isFetching = filters.mode === 'steu' ? steuFetching : sclFetching;
  const {
    download: downloadSteuCsv,
    isLoading: isSteuExportLoading,
    downloadError: steuDownloadError,
    setDownloadError: setSteuDownloadError,
  } = useCsvExportDownload(downloadEvenementSteuExport);
  const {
    download: downloadSclCsv,
    isLoading: isSclExportLoading,
    downloadError: sclDownloadError,
    setDownloadError: setSclDownloadError,
  } = useCsvExportDownload(downloadEvenementSclExport);

  const getTableData = (row: EvenementSteuDto | EvenementSclDto) => {
    const codeSandre =
      filters.mode === 'scl' ? (row as EvenementSclDto).systemeCollecteCode : row.ouvrageDepollutionCode;
    const nom = filters.mode === 'scl' ? (row as EvenementSclDto).systemeCollecteNom : row.ouvrageDepollutionNom;

    const baseRow = [
      renderPrisEnCompteBadge(row.prisEnCompte),
      codeSandre,
      nom ?? '-',
      formatDate(row.date),
      `${row.typeEvenementCode}-${row.typeEvenementLibelle}`,
      row.finalite ?? '-',
      row.commentaire ?? '-',
    ];

    if (filters.mode === 'scl') {
      const sclRow = row as EvenementSclDto;
      return [...baseRow, `${sclRow.pointMesureNumero} - ${sclRow.pointMesureLibelle ?? '-'}`];
    }
    return baseRow;
  };

  const handleDateSort = (nextSortBy: EvenementSteuSortByValue, nextSortOrder: 'ASC' | 'DESC') => {
    updateFilter({ sortBy: nextSortBy, sortOrder: nextSortOrder });
  };

  const isExportLoading = isScl ? isSclExportLoading : isSteuExportLoading;
  const downloadError = isScl ? sclDownloadError : steuDownloadError;
  const setDownloadError = isScl ? setSclDownloadError : setSteuDownloadError;
  const canExport = hasOuvrageSelected && !isLoading && !isFetching && (data?.total ?? 0) > 0;

  const handleExport = () => {
    if (!canExport) {
      return;
    }

    if (isScl) {
      void downloadSclCsv(sclQuery, `evenement-scl-${filters.year}.csv`);
      return;
    }

    void downloadSteuCsv(steuQuery, `evenement-steu-${filters.year}.csv`);
  };

  return (
    <div className={fr.cx('fr-container', 'fr-py-2w')}>
      <Notice
        title="Les données ne sont pas en temps réel"
        description={` - Données mises à jour le ${getPreviousSunday()}`}
        severity="info"
        className={fr.cx('fr-mb-2w')}
      />
      <h1>Tableau de bord événements</h1>

      {downloadError && (
        <Alert
          severity="error"
          title="Erreur d'export"
          description={downloadError}
          closable
          onClose={() => setDownloadError(null)}
          className={fr.cx('fr-mb-2w')}
        />
      )}

      <div className="fr-grid-row fr-grid-row--gutters fr-mb-4w">
        <div className="fr-col-6 fr-col-lg-3 fr-col-xl-2">
          <RadioButtons
            legend="Type d'ouvrage"
            orientation="horizontal"
            hintText={<br />}
            options={[
              {
                label: 'STEU',
                nativeInputProps: {
                  checked: filters.mode === 'steu',
                  onChange: () => handleModeChange('steu'),
                },
              },
              {
                label: 'SCL',
                nativeInputProps: {
                  checked: filters.mode === 'scl',
                  onChange: () => handleModeChange('scl'),
                },
              },
            ]}
          />
        </div>
        <div className="fr-col-6 fr-col-lg-2 fr-col-xl-2">
          <Select
            label="Année"
            hint={<br />}
            nativeSelectProps={{
              value: filters.year.toString(),
              onChange: (e: ChangeEvent<HTMLSelectElement>) => updateFilter({ year: parseInt(e.target.value) }),
            }}
          >
            {yearOptions.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </Select>
        </div>
        <div className={`fr-col-12 fr-col-lg-7 fr-col-xl-4`}>
          <SelectAutocomplete
            label={isScl ? 'Système de collecte' : 'Station'}
            hintText={ouvragesLoadingCurrent ? 'Recherche en cours...' : 'Saisissez au moins 2 caractères'}
            placeholder={isScl ? 'Rechercher un SCL' : 'Rechercher une station'}
            options={ouvragesOptions}
            value={currentOuvrageValue || null}
            onChange={handleOuvrageChange}
            onInputChange={isScl ? setSclSearch : setOuvrageSearch}
            clientSideFilter={false}
          />
        </div>
        <div className="fr-col-12 fr-col-lg-6 fr-col-xl-2">
          <Select
            label="Type d'événement"
            hint={<br />}
            disabled={!hasOuvrageSelected}
            nativeSelectProps={{
              value: filters.typeEvenementCode,
              onChange: (e: ChangeEvent<HTMLSelectElement>) => updateFilter({ typeEvenementCode: e.target.value }),
            }}
          >
            <option value="">Tous les types</option>
            {(types || []).map((t) => (
              <option key={t.elementNomenclatureCode} value={t.elementNomenclatureCode}>
                {t.elementNomenclatureLibelle}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {isScl && (
        <>
          <h2 id="evenement-filtres-avances-title" className={fr.cx('fr-h6', 'fr-mb-2w')} style={{ textAlign: 'left' }}>
            Filtres avancés
          </h2>
          <section aria-labelledby="evenement-filtres-avances-title" className={fr.cx('fr-mb-4w')}>
            <div className="fr-grid-row fr-grid-row--gutters">
              <div className="fr-col-12 fr-col-lg-3 fr-col-xl-2">
                <Select
                  label="Type de point"
                  hint={<br />}
                  disabled={!hasOuvrageSelected}
                  nativeSelectProps={{
                    value: filters.typePointMesure,
                    onChange: handleTypePointMesureChange,
                  }}
                >
                  <option value="tous">Tous</option>
                  <option value="reglementaire">Réglementaire (A/M)</option>
                  <option value="logique">Logique (R/S)</option>
                </Select>
              </div>
              <div className="fr-col-12 fr-col-lg-6 fr-col-xl-4">
                <SelectAutocomplete
                  label="Point de mesures"
                  hintText={<br />}
                  placeholder="Rechercher un point de mesure"
                  options={pointMesureOptions}
                  value={filters.pointMesureId || null}
                  onChange={handlePointMesureChange}
                  disabled={!hasOuvrageSelected}
                />
              </div>
            </div>
          </section>
        </>
      )}

      <TableLoader
        isLoading={isLoading && hasOuvrageSelected}
        isFetching={isFetching}
        hasOuvrageSelected={hasOuvrageSelected}
      >
        <div className={fr.cx('fr-mb-2w')} style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button type="button" priority="secondary" onClick={handleExport} disabled={!canExport || isExportLoading}>
            Exporter CSV
          </Button>
        </div>
        <FixedHeightTable
          data={(data?.data || []).map(getTableData)}
          isFetching={isFetching}
          pageSize={pageSize}
          rowHeight="two-lines"
          headers={[
            'Pris en compte',
            'Code Sandre',
            'Nom',
            <SortableHeader
              key="date"
              label="Date"
              field="date"
              sortBy={filters.sortBy as EvenementSteuSortByValue | undefined}
              sortOrder={filters.sortOrder}
              onSort={handleDateSort}
            />,
            "Type d'événement",
            'Finalité',
            'Commentaire',
            ...(filters.mode === 'scl' ? ['Point de mesures'] : []),
          ]}
        />
        {Math.ceil((data?.total || 0) / pageSize) > 1 && (
          <Pagination
            count={Math.ceil((data?.total || 0) / pageSize)}
            defaultPage={page}
            getPageLinkProps={(pageNumber: number) => ({
              href: `#page-${pageNumber}`,
              onClick: (e: React.MouseEvent<HTMLAnchorElement>) => {
                e.preventDefault();
                setPage(pageNumber);
              },
            })}
          />
        )}
      </TableLoader>
    </div>
  );
};
