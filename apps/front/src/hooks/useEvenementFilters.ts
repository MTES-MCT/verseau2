import { useSearchParams } from 'react-router';
import {
  CURRENT_EVENEMENT_YEAR,
  listEvenementScl,
  listEvenementSteu,
  TypePointMesure,
  type EvenementSteuSortByValue,
  type EvenementSclSortByValue,
  type TypePointMesureValue,
} from '@lib/dossier';

export type SortByValue = EvenementSteuSortByValue | EvenementSclSortByValue;

export interface FilterState {
  mode: 'steu' | 'scl';
  year: number;
  typeEvenementCode: string;
  typePointMesure: TypePointMesureValue;
  pointMesureId: string;
  ouvrageDepollutionCode: string;
  systemeCollecteCode: string;
  sortBy?: SortByValue;
  sortOrder?: 'ASC' | 'DESC';
}

function readFilters(searchParams: URLSearchParams): FilterState {
  const mode = searchParams.get('mode') === 'scl' ? 'scl' : 'steu';
  const schema = mode === 'scl' ? listEvenementScl.query.shape : listEvenementSteu.query.shape;
  const pointMesureId = Number(searchParams.get('pointMesureId'));

  return {
    mode,
    year: schema.year.safeParse(searchParams.get('year')).data ?? CURRENT_EVENEMENT_YEAR,
    typeEvenementCode: searchParams.get('typeEvenementCode') || '',
    typePointMesure:
      mode === 'scl' ? (TypePointMesure.safeParse(searchParams.get('typePointMesure')).data ?? 'tous') : 'tous',
    pointMesureId:
      mode === 'scl' && Number.isSafeInteger(pointMesureId) && pointMesureId > 0 ? String(pointMesureId) : '',
    ouvrageDepollutionCode: mode === 'steu' ? searchParams.get('ouvrageDepollutionCode') || '' : '',
    systemeCollecteCode: mode === 'scl' ? searchParams.get('systemeCollecteCode') || '' : '',
    sortBy: schema.sortBy.safeParse(searchParams.get('sortBy')).data,
    sortOrder: schema.sortOrder.safeParse(searchParams.get('sortOrder')).data,
  };
}

function writeFilters(searchParams: URLSearchParams, filters: FilterState, page: number): URLSearchParams {
  const nextParams = new URLSearchParams(searchParams);
  const values = {
    ...filters,
    mode: filters.mode === 'steu' ? undefined : filters.mode,
    typePointMesure: filters.typePointMesure === 'tous' ? undefined : filters.typePointMesure,
    page: page === 1 ? undefined : page,
  };

  for (const [key, value] of Object.entries(values)) {
    if (value === '' || value === undefined) {
      nextParams.delete(key);
    } else {
      nextParams.set(key, String(value));
    }
  }
  return nextParams;
}

export const useEvenementFilters = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = readFilters(searchParams);
  const page = listEvenementSteu.query.shape.page.safeParse(searchParams.get('page')).data ?? 1;

  const setPage = (nextPage: number) => {
    setSearchParams(writeFilters(searchParams, filters, nextPage));
  };

  const updateFilter = (newFilters: Partial<FilterState>) => {
    const updated = { ...filters, ...newFilters };
    if (updated.mode !== filters.mode) {
      updated.sortBy = undefined;
      updated.sortOrder = undefined;
      updated.ouvrageDepollutionCode = '';
      updated.systemeCollecteCode = '';
      updated.typeEvenementCode = '';
      updated.pointMesureId = '';
      updated.typePointMesure = 'tous';
    }
    setSearchParams(writeFilters(searchParams, updated, 1));
  };

  return { filters, updateFilter, page, setPage };
};
