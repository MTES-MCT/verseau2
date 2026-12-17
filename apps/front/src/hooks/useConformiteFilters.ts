import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import type {
  ConformiteSclSortByValue,
  ConformiteSteuSortByValue,
  RouteQuery,
  TrancheObligationRfa,
} from '@lib/dossier';
import { CURRENT_CONFORMITE_YEAR, FIRST_CONFORMITE_YEAR, listConformiteScl, listConformiteSteu } from '@lib/dossier';
import { useConformiteScl, useConformiteSteu } from './useConformite';

const PAGE_SIZE = 20;
const DEFAULT_CONFORMITE_YEAR = Math.max(FIRST_CONFORMITE_YEAR, CURRENT_CONFORMITE_YEAR - 1);

type SortByValue = ConformiteSteuSortByValue | ConformiteSclSortByValue;

export interface FilterState {
  mode: 'steu' | 'scl';
  year: string;
  ouvrageCode: string;
  trancheObligationRfa: TrancheObligationRfa | ''; // TODO : remove trancheObligationRfa ?
  impact: 'avec' | 'sans' | '';
  sortBy?: SortByValue;
  sortOrder?: 'ASC' | 'DESC';
}

function readFilters(params: URLSearchParams): FilterState {
  const mode = params.get('mode') === 'scl' ? 'scl' : 'steu';
  const schema = mode === 'scl' ? listConformiteScl.query.shape : listConformiteSteu.query.shape;
  return {
    mode,
    year: String(schema.year.safeParse(params.get('year')).data ?? DEFAULT_CONFORMITE_YEAR),
    ouvrageCode: params.get(mode === 'scl' ? 'systemeCollecteCode' : 'ouvrageDepollutionCode')?.trim() ?? '',
    trancheObligationRfa: schema.trancheObligationRfa.safeParse(params.get('trancheObligationRfa')).data ?? '',
    impact: schema.impact.safeParse(params.get('impact')).data ?? '',
    sortBy: schema.sortBy.safeParse(params.get('sortBy')).data,
    sortOrder: schema.sortOrder.safeParse(params.get('sortOrder')).data,
  };
}

function writeFilters(params: URLSearchParams, { mode, ouvrageCode, ...filters }: FilterState, page: number) {
  const next = new URLSearchParams(params);
  const values = {
    ...filters,
    mode: mode === 'scl' ? mode : undefined,
    ouvrageDepollutionCode: mode === 'steu' ? ouvrageCode : undefined,
    systemeCollecteCode: mode === 'scl' ? ouvrageCode : undefined,
    page: page === 1 ? undefined : page,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value === '' || value === undefined) {
      next.delete(key);
    } else {
      next.set(key, String(value));
    }
  }
  return next;
}

function buildSteuQuery(submitted: FilterState, page: number): RouteQuery<typeof listConformiteSteu> {
  return {
    year: Number(submitted.year),
    ...(submitted.ouvrageCode ? { ouvrageDepollutionCode: submitted.ouvrageCode } : {}),
    ...(submitted.trancheObligationRfa ? { trancheObligationRfa: submitted.trancheObligationRfa } : {}), // TODO : remove trancheObligationRfa ?
    ...(submitted.impact ? { impact: submitted.impact } : {}),
    ...(submitted.sortBy ? { sortBy: submitted.sortBy as ConformiteSteuSortByValue } : {}),
    ...(submitted.sortOrder ? { sortOrder: submitted.sortOrder } : {}),
    page,
    pageSize: PAGE_SIZE,
  };
}

function buildSclQuery(submitted: FilterState, page: number): RouteQuery<typeof listConformiteScl> {
  return {
    year: Number(submitted.year),
    ...(submitted.ouvrageCode ? { systemeCollecteCode: submitted.ouvrageCode } : {}),
    ...(submitted.trancheObligationRfa ? { trancheObligationRfa: submitted.trancheObligationRfa } : {}), // TODO : remove trancheObligationRfa ?
    ...(submitted.impact ? { impact: submitted.impact } : {}),
    ...(submitted.sortBy ? { sortBy: submitted.sortBy as ConformiteSclSortByValue } : {}),
    ...(submitted.sortOrder ? { sortOrder: submitted.sortOrder } : {}),
    page,
    pageSize: PAGE_SIZE,
  };
}

export function useConformiteFilters() {
  const [searchParams, setSearchParams] = useSearchParams();
  const form = readFilters(searchParams);
  const page = listConformiteSteu.query.shape.page.safeParse(searchParams.get('page')).data ?? 1;
  const yearOptions = useMemo(
    () =>
      [CURRENT_CONFORMITE_YEAR, CURRENT_CONFORMITE_YEAR - 1]
        .filter((year, index, years) => year >= FIRST_CONFORMITE_YEAR && years.indexOf(year) === index)
        .map((year) => year.toString()),
    [],
  );

  const hasOuvrageSelected = !!form.ouvrageCode;

  const steuQuery = buildSteuQuery(form, page);
  const sclQuery = buildSclQuery(form, page);

  const steuResult = useConformiteSteu(steuQuery, form.mode === 'steu' && hasOuvrageSelected);
  const sclResult = useConformiteScl(sclQuery, form.mode === 'scl' && hasOuvrageSelected);

  const activeResult = form.mode === 'steu' ? steuResult : sclResult;
  const totalPages = activeResult.data ? Math.ceil(activeResult.data.total / PAGE_SIZE) : 0;

  function setPage(nextPage: number) {
    setSearchParams(writeFilters(searchParams, form, nextPage));
  }

  function updateMode(mode: FilterState['mode']) {
    const updated = { ...form, mode, ouvrageCode: '', sortBy: undefined, sortOrder: undefined };
    setSearchParams(writeFilters(searchParams, updated, 1));
  }

  function updateForm(field: Exclude<keyof FilterState, 'mode' | 'sortBy' | 'sortOrder'>, value: string) {
    setSearchParams(writeFilters(searchParams, { ...form, [field]: value }, 1));
  }

  function setSort(sortBy: SortByValue, sortOrder: 'ASC' | 'DESC') {
    setSearchParams(writeFilters(searchParams, { ...form, sortBy, sortOrder }, 1));
  }

  return {
    form,
    appliedYear: Number(form.year),
    hasOuvrageSelected,
    updateForm,
    updateMode,
    setSort,
    yearOptions,
    data: activeResult.data,
    isLoading: activeResult.isLoading,
    isFetching: activeResult.isFetching,
    error: activeResult.error,
    page,
    setPage,
    totalPages,
    PAGE_SIZE,
  };
}
