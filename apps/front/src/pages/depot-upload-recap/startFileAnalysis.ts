import type { AnalysisMessage } from './analyseFile';

export function startFileAnalysis(file: File, report: (message: AnalysisMessage) => void) {
  let worker: Worker | undefined;
  const controller = new AbortController();
  const { signal } = controller;

  function stopWorker() {
    worker?.terminate();
    worker = undefined;
  }

  async function fallback() {
    stopWorker();
    try {
      const { analyseFile } = await import('./analyseFile');
      signal.throwIfAborted();
      const result = await analyseFile(file, (percent) => report({ type: 'progress', percent }), signal);
      if (!signal.aborted) {
        report({ type: 'success', result });
      }
    } catch {
      if (!signal.aborted) {
        report({ type: 'error' });
      }
    }
  }

  report({ type: 'progress', percent: 0 });
  try {
    worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => {
      if (!worker) {
        return;
      }
      if (data.type !== 'progress') {
        stopWorker();
      }
      report(data);
    };
    worker.onerror = worker.onmessageerror = () => {
      if (worker) {
        report({ type: 'progress', percent: 0 });
        void fallback();
      }
    };
    worker.postMessage(file);
  } catch {
    void fallback();
  }

  return () => {
    stopWorker();
    controller.abort();
  };
}
