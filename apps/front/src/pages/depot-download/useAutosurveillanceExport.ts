import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ApiError } from '../../api/apiClient';
import {
  fetchAutosurveillanceExportFile,
  fetchAutosurveillanceExports,
  requestAutosurveillanceExport,
} from '../../api/autosurveillanceExport';
import { triggerFileDownload } from '../../helper/fileDownload';

const POLL_INTERVAL_MS = 15_000;

export function useAutosurveillanceExports(
  accountKey: string,
  page: number,
  pageSize: number,
  isActive: boolean,
  latestExportId?: string,
) {
  return useQuery({
    // A request accepted after a list fetch started must appear in a fresh list.
    queryKey: ['autosurveillance-exports', accountKey, latestExportId, page, pageSize],
    queryFn: () => fetchAutosurveillanceExports({ page, pageSize }),
    enabled: isActive,
    placeholderData: keepPreviousData,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.status === 'success' && state.data?.data.some(({ status }) => status === 'pending')
        ? POLL_INTERVAL_MS
        : false,
  });
}

export function useAutosurveillanceExportDownload() {
  return useMutation({
    mutationFn: async (id: string) => {
      const { blob, filename } = await fetchAutosurveillanceExportFile(id);
      triggerFileDownload(blob, filename ?? `autosurveillance-${id}.xml`);
    },
    networkMode: 'always',
  });
}

export function useAutosurveillanceExportSubmit() {
  return useMutation({
    mutationFn: requestAutosurveillanceExport,
    networkMode: 'always',
  });
}

export function exportErrorMessage(error: unknown, action: 'submit' | 'download' | 'list') {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 400:
        return 'La demande est invalide. Vérifiez les critères saisis.';
      case 401:
        return 'Votre session a expiré. Reconnectez-vous pour continuer.';
      case 403:
        if (action === 'list') {
          return 'Votre compte ne permet pas de consulter les demandes d’export.';
        }
        return 'Votre compte ne permet pas cet export. Vérifiez vos droits sur les ouvrages et le type de flux.';
      case 404:
        return 'Cette demande n’est plus disponible. Elle a pu expirer ou ne plus être accessible à votre compte.';
      case 409:
        return action === 'submit'
          ? 'Cette demande existe avec des critères différents. Modifiez les critères avant de réessayer.'
          : 'Le fichier n’est pas disponible pour le moment.';
      case 422:
        return 'Les critères ont été refusés. Vérifiez la période, les ouvrages et le type de données.';
      case 429:
        return 'Trop de demandes ont été effectuées. Patientez quelques instants avant de réessayer.';
      case 502:
      case 503:
      case 504:
        return 'Le service de téléchargement est momentanément indisponible. Réessayez dans quelques instants.';
    }
  }

  switch (action) {
    case 'submit':
      return 'La demande n’a pas pu être envoyée. Réessayez.';
    case 'download':
      return 'Le fichier n’a pas pu être téléchargé. Réessayez.';
    case 'list':
      return 'Les demandes d’export n’ont pas pu être chargées. Réessayez.';
  }
}
