import { getIndicateursSteu, type RouteQuery } from '@lib/dossier';
import { NO_AUTHORIZED_OUVRAGES } from '@lib/shared';
import { apiCall, ApiError } from './apiClient';

export async function fetchIndicateursSteu(query: RouteQuery<typeof getIndicateursSteu>) {
  try {
    return await apiCall(getIndicateursSteu, { query });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.code === NO_AUTHORIZED_OUVRAGES) {
      return { data: [], total: 0, page: query.page, pageSize: query.pageSize };
    }
    throw error;
  }
}
