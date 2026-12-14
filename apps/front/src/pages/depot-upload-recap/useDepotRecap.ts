import { useMemo, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  checkScenarioCodeAndVersion,
  parseScenarioAssainissementXml,
  isFluxQualifie,
  type FctAssainissement,
} from '@lib/parser';
import { initializeUpload, uploadDepotFile, completeUpload, type DepotUploadSession } from '../../api/depot';
import { fetchParametresFromCodes } from '../../api/referentiel';
import { useCheckDroitsDeDepot } from '../../hooks/useCheckDroitsDeDepot';
import { ApiError } from '../../api/apiError';

export function useDepotRecap() {
  const parseMutation = useMutation({
    mutationFn: async (selected: File) => {
      if (!/\.xml$/i.test(selected.name)) {
        throw new Error('Le fichier doit être au format XML.');
      }
      const xml = await selected.text();
      const parsed = await parseScenarioAssainissementXml(xml);
      if (!parsed.scenario || !checkScenarioCodeAndVersion(parsed.scenario)) {
        throw new Error('Le fichier doit être un scénario FCT_ASSAIN version 3 ou 4');
      }
      return parsed;
    },
  });
  const file = parseMutation.variables ?? null;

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
    if (selected) {
      parseMutation.mutate(selected);
    } else {
      parseMutation.reset();
    }
  }

  const parsedData = parseMutation.data;

  const { cdOuvrageDepollutionList, cdSystemeCollecteList } = useMemo(() => {
    if (!parsedData) {
      return { cdOuvrageDepollutionList: [], cdSystemeCollecteList: [] };
    }
    const ouvrages = new Set<string>();
    const systemes = new Set<string>();
    parsedData.ouvrages?.forEach((o) => {
      if (o.cdOuvrageDepollution) {
        ouvrages.add(o.cdOuvrageDepollution);
      }
    });
    parsedData.systemesCollecte?.forEach((s) => {
      if (s.cdSystemeCollecte) {
        systemes.add(s.cdSystemeCollecte);
      }
    });
    return {
      cdOuvrageDepollutionList: Array.from(ouvrages),
      cdSystemeCollecteList: Array.from(systemes),
    };
  }, [parsedData]);

  const fluxQualifieVal = useMemo(() => (parsedData ? isFluxQualifie(parsedData) : false), [parsedData]);

  const { status: droitsDeDepotStatus, query: droitsQuery } = useCheckDroitsDeDepot({
    cdOuvrageDepollutionList,
    cdSystemeCollecteList,
    isFluxQualifie: fluxQualifieVal,
    enabled: parseMutation.isSuccess,
  });

  const totalAnalyses = useMemo(() => (parsedData ? countAnalyses(parsedData) : 0), [parsedData]);
  const params = useMemo(() => (parsedData ? extractParams(parsedData) : []), [parsedData]);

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
    totalAnalyses,
    parseMutation,
    uploadMutation,
    droitsDeDepotStatus,
    retryDroits: () => droitsQuery.refetch(),
    handleFinalize,
  };
}

function countAnalyses(parsed: FctAssainissement): number {
  let count = 0;
  const add = (list?: FctAssainissement['ouvrages']) => {
    list?.forEach((item) => {
      item.pointMesure?.forEach((pm) => {
        pm.prelevement?.forEach((prlv) => {
          count += prlv.analyse?.length ?? 0;
        });
      });
    });
  };
  add(parsed.ouvrages);
  parsed.systemesCollecte?.forEach((sc) => {
    sc.pointMesure?.forEach((pm) => {
      pm.prelevement?.forEach((prlv) => {
        count += prlv.analyse?.length ?? 0;
      });
    });
  });
  return count;
}

function extractParams(parsed: FctAssainissement): string[] {
  const params = new Set<string>();
  const collect = (list?: FctAssainissement['ouvrages']) => {
    list?.forEach((item) => {
      item.pointMesure?.forEach((pm) => {
        pm.prelevement?.forEach((prlv) => {
          prlv.analyse?.forEach((a) => {
            if (a.cdParametre) {
              params.add(a.cdParametre);
            }
          });
        });
      });
    });
  };
  collect(parsed.ouvrages);
  parsed.systemesCollecte?.forEach((sc) => {
    sc.pointMesure?.forEach((pm) => {
      pm.prelevement?.forEach((prlv) => {
        prlv.analyse?.forEach((a) => {
          if (a.cdParametre) {
            params.add(a.cdParametre);
          }
        });
      });
    });
  });
  return Array.from(params);
}
