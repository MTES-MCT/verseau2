import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { AnalysisMessage } from './analyseFile';
import { initializeUpload, uploadDepotFile, completeUpload, type DepotUploadSession } from '../../api/depot';
import { fetchParametresFromCodes } from '../../api/referentiel';
import { useCheckDroitsDeDepot } from '../../hooks/useCheckDroitsDeDepot';
import { ApiError } from '../../api/apiError';

export function useDepotRecap() {
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisMessage | null>(null);
  const activeWorker = useRef<Worker | null>(null);
  useEffect(() => stopAnalysis, []);

  function stopAnalysis() {
    activeWorker.current?.terminate();
    activeWorker.current = null;
  }

  const pendingUpload = useRef<{
    session: DepotUploadSession;
    uploaded: boolean;
  } | null>(null);

  const uploadMutation = useMutation({
    mutationFn: async (selected: File) => {
      const xmlFile = new File([selected], selected.name, { type: 'application/xml' });
      let pending = pendingUpload.current;
      if (!pending || (!pending.uploaded && Date.parse(pending.session.expiresAt) <= Date.now())) {
        pending = { session: await initializeUpload(xmlFile), uploaded: false };
        pendingUpload.current = pending;
      }
      if (!pending.uploaded) {
        await uploadDepotFile(xmlFile, pending.session);
        pending.uploaded = true;
      }
      try {
        return await completeUpload(pending.session.depotId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 410) {
          pendingUpload.current = null;
        }
        throw error;
      }
    },
  });

  function selectFile(selected: File | null) {
    if (uploadMutation.isPending) {
      return;
    }
    pendingUpload.current = null;
    uploadMutation.reset();
    stopAnalysis();
    setFile(selected);
    if (!selected) {
      setAnalysis(null);
      return;
    }
    if (!/\.xml$/i.test(selected.name)) {
      setAnalysis({ type: 'error' });
      return;
    }
    setAnalysis({ type: 'progress', percent: 0 });
    try {
      const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      activeWorker.current = worker;
      const receive = (message: AnalysisMessage) => {
        if (activeWorker.current !== worker) {
          return;
        }
        if (message.type !== 'progress') {
          stopAnalysis();
        }
        setAnalysis(message);
      };
      worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => receive(data);
      worker.onerror = worker.onmessageerror = () => receive({ type: 'error' });
      worker.postMessage(selected);
    } catch {
      stopAnalysis();
      setAnalysis({ type: 'error' });
    }
  }

  const parsedData = analysis?.type === 'success' ? analysis.result : undefined;

  const { status: droitsDeDepotStatus, query: droitsQuery } = useCheckDroitsDeDepot({
    cdOuvrageDepollutionList: parsedData?.cdOuvrageDepollutionList ?? [],
    cdSystemeCollecteList: parsedData?.cdSystemeCollecteList ?? [],
    isFluxQualifie: parsedData?.isFluxQualifie ?? false,
    enabled: !!parsedData,
  });

  const params = parsedData?.params ?? [];

  const handleFinalize = () => {
    if (
      !file ||
      !parsedData ||
      droitsDeDepotStatus !== 'authorized' ||
      uploadMutation.isPending ||
      uploadMutation.isSuccess
    ) {
      return;
    }
    uploadMutation.mutate(file);
  };

  const parametresQuery = useQuery({
    queryKey: ['referentiel', 'codes-to-parametres', params],
    queryFn: () => fetchParametresFromCodes(params),
    enabled: params.length > 0,
    staleTime: Infinity,
  });

  const parametreNames = useMemo(() => {
    return (parametresQuery.data ?? []).filter((p): p is string => p !== null);
  }, [parametresQuery.data]);

  return {
    file,
    selectFile,
    parsedData,
    parametreNames,
    analysis,
    uploadMutation,
    droitsDeDepotStatus,
    retryDroits: () => droitsQuery.refetch(),
    handleFinalize,
  };
}
