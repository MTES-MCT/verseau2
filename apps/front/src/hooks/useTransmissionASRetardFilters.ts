import { useSearchParams } from 'react-router';
import {
  CURRENT_TRANSMISSION_YEAR,
  listTransmissionASRetardScl,
  listTransmissionASRetardSteu,
  type TransmissionASRetardSteuSortByValue,
  type TransmissionASRetardSclSortByValue,
} from '@lib/dossier';

export type SortByValue = TransmissionASRetardSteuSortByValue | TransmissionASRetardSclSortByValue;

export interface FilterState {
  mode: 'steu' | 'scl';
  year: number;
  ouvrageCode: string;
  sortBy: SortByValue;
  sortOrder: 'ASC' | 'DESC';
}

const defaultSort = { sortBy: 'nbJoursRetard', sortOrder: 'DESC' } as const;

function readFilters(params: URLSearchParams): FilterState {
  const mode = params.get('mode') === 'scl' ? 'scl' : 'steu';
  const schema = mode === 'scl' ? listTransmissionASRetardScl.query.shape : listTransmissionASRetardSteu.query.shape;
  return {
    mode,
    year: schema.year.safeParse(params.get('year')).data ?? CURRENT_TRANSMISSION_YEAR,
    ouvrageCode: params.get(mode === 'scl' ? 'systemeCollecteCode' : 'ouvrageDepollutionCode')?.trim() ?? '',
    sortBy: schema.sortBy.safeParse(params.get('sortBy')).data ?? defaultSort.sortBy,
    sortOrder: schema.sortOrder.safeParse(params.get('sortOrder')).data ?? defaultSort.sortOrder,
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

export const useTransmissionASRetardFilters = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = readFilters(searchParams);
  const page = listTransmissionASRetardSteu.query.shape.page.safeParse(searchParams.get('page')).data ?? 1;

  const setPage = (nextPage: number) => {
    setSearchParams(writeFilters(searchParams, filters, nextPage));
  };

  const updateFilter = (newFilters: Partial<FilterState>) => {
    const updated = { ...filters, ...newFilters };
    if (updated.mode !== filters.mode) {
      updated.ouvrageCode = '';
      updated.sortBy = defaultSort.sortBy;
      updated.sortOrder = defaultSort.sortOrder;
    }
    setSearchParams(writeFilters(searchParams, updated, 1));
  };

  return { filters, updateFilter, page, setPage };
};
