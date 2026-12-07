import { useQuery } from '@tanstack/react-query';
import { fetchDepotStatus } from '../api/depot';

export function useDepotStatus(depotId?: string) {
  return useQuery({
    queryKey: ['depot-status', depotId],
    queryFn: () => fetchDepotStatus(depotId!),
    enabled: Boolean(depotId),
    retry: false,
  });
}
