import { checkScenarioCodeAndVersion, isFluxQualifie, parseScenarioAssainissementXml } from '@lib/parser';

async function* readXml(file: File, onProgress: (percent: number) => void, mainThreadSignal?: AbortSignal) {
  const decoder = new TextDecoder();
  const chunkSize = 256 * 1024;
  let lastPercent = 0;
  let lastYield = performance.now();
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    if (mainThreadSignal && performance.now() - lastYield >= 16) {
      // Give rendering and cancellation a turn between synchronous SAX writes.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      mainThreadSignal.throwIfAborted();
      lastYield = performance.now();
    }
    const bytes = await file.slice(offset, offset + chunkSize).arrayBuffer();
    mainThreadSignal?.throwIfAborted();
    yield decoder.decode(bytes, { stream: true });

    // The parser requests the next chunk only after processing the previous one.
    const percent = Math.min(99, Math.floor(((offset + bytes.byteLength) * 100) / file.size));
    if (percent > lastPercent) {
      onProgress(percent);
      lastPercent = percent;
    }
  }
  yield decoder.decode();
}

export async function analyseFile(file: File, onProgress: (percent: number) => void, mainThreadSignal?: AbortSignal) {
  const parsed = await parseScenarioAssainissementXml(readXml(file, onProgress, mainThreadSignal));
  mainThreadSignal?.throwIfAborted();
  if (!parsed.scenario || !checkScenarioCodeAndVersion(parsed.scenario)) {
    throw new Error('Le fichier doit être un scénario FCT_ASSAIN version 3 ou 4');
  }

  const ouvrages = new Set<string>();
  const systemes = new Set<string>();
  const params = new Set<string>();
  let totalAnalyses = 0;
  for (const ouvrage of parsed.ouvrages) {
    if (ouvrage.cdOuvrageDepollution) {
      ouvrages.add(ouvrage.cdOuvrageDepollution);
    }
  }
  for (const systeme of parsed.systemesCollecte) {
    if (systeme.cdSystemeCollecte) {
      systemes.add(systeme.cdSystemeCollecte);
    }
  }
  for (const item of [...parsed.ouvrages, ...parsed.systemesCollecte]) {
    for (const point of item.pointMesure ?? []) {
      for (const prelevement of point.prelevement ?? []) {
        for (const analyse of prelevement.analyse ?? []) {
          totalAnalyses++;
          if (analyse.cdParametre) {
            params.add(analyse.cdParametre);
          }
        }
      }
    }
  }
  const summary = {
    scenario: parsed.scenario,
    totalAnalyses,
    params: [...params],
    cdOuvrageDepollutionList: [...ouvrages],
    cdSystemeCollecteList: [...systemes],
    isFluxQualifie: isFluxQualifie(parsed),
  };
  onProgress(100);
  return summary;
}

export type AnalysisMessage =
  | { type: 'progress'; percent: number }
  | { type: 'success'; result: Awaited<ReturnType<typeof analyseFile>> }
  | { type: 'error' };
