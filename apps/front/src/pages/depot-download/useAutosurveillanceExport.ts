import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { getAutosurveillanceExportStatus } from '@lib/dossier';
import { useState } from 'react';
import { ApiError } from '../../api/apiClient';
import {
  fetchAutosurveillanceExportFile,
  fetchAutosurveillanceExportStatus,
  fetchAutosurveillanceExports,
  requestAutosurveillanceExport,
} from '../../api/autosurveillanceExport';
import { triggerFileDownload } from '../../helper/fileDownload';

const POLL_INTERVAL_MS = 5_000;

export function useAutosurveillanceExports(accountKey: string, page: number, pageSize: number, isActive: boolean) {
  return useQuery({
    queryKey: ['autosurveillance-exports', accountKey, page, pageSize],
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

export function useAutosurveillanceExport(accountKey: string, isActive: boolean) {
  const storageKey = `autosurveillance-export:${accountKey}`;
  const [exportId, setExportId] = useState(() => {
    try {
      const saved = getAutosurveillanceExportStatus.params.safeParse({
        exportId: sessionStorage.getItem(storageKey),
      });
      return saved.success ? saved.data.exportId : null;
    } catch {
      return null;
    }
  });

  const saveExportId = (id: string | null) => {
    setExportId(id);
    try {
      if (id) {
        sessionStorage.setItem(storageKey, id);
      } else {
        sessionStorage.removeItem(storageKey);
      }
    } catch {
      // The export remains available in the page if storage is disabled.
    }
  };

  const submit = useMutation({
    mutationFn: requestAutosurveillanceExport,
    networkMode: 'always',
    onSuccess: ({ exportId }) => saveExportId(exportId),
  });

  const status = useQuery({
    queryKey: ['autosurveillance-export', accountKey, exportId],
    queryFn: () => fetchAutosurveillanceExportStatus(exportId!),
    enabled: isActive && exportId !== null,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    retryOnMount: false,
    refetchInterval: ({ state }) => (state.status === 'success' && state.data === 'pending' ? POLL_INTERVAL_MS : false),
  });

  const download = useAutosurveillanceExportDownload();

  const startNewRequest = () => {
    saveExportId(null);
    submit.reset();
    download.reset();
  };

  return { exportId, submit, status, download, startNewRequest };
}

export function exportErrorMessage(error: unknown, action: 'submit' | 'status' | 'download' | 'list') {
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
    case 'status':
      return 'L’état de la demande n’a pas pu être vérifié. Réessayez.';
    case 'download':
      return 'Le fichier n’a pas pu être téléchargé. Réessayez.';
    case 'list':
      return 'Les demandes d’export n’ont pas pu être chargées. Réessayez.';
  }
}
