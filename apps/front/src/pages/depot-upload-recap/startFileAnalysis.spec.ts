// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import type { AnalysisMessage } from './analyseFile';
import { startFileAnalysis } from './startFileAnalysis';

const xml = `<FctAssain><Scenario><CodeScenario>FCT_ASSAIN</CodeScenario>
  <VersionScenario>4</VersionScenario><Emetteur><NomIntervenant>Test</NomIntervenant></Emetteur>
  </Scenario>${' '.repeat(300_000)}
  <OuvrageDepollution><CdOuvrageDepollution>123</CdOuvrageDepollution></OuvrageDepollution></FctAssain>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(['unavailable', 'failed to load'])('analyses locally when the worker is %s', async (failure) => {
  const terminate = vi.fn();
  class BrokenWorker {
    onerror!: () => void;
    terminate = terminate;
    postMessage() {
      queueMicrotask(() => this.onerror());
    }
  }
  vi.stubGlobal('Worker', failure === 'unavailable' ? undefined : BrokenWorker);
  const progress: number[] = [];
  const outcome = await new Promise<AnalysisMessage>((resolve) => {
    startFileAnalysis(new File([xml], 'test.xml'), (message) => {
      if (message.type === 'progress') {
        progress.push(message.percent);
      } else {
        resolve(message);
      }
    });
  });
  expect(outcome).toMatchObject({ type: 'success', result: { cdOuvrageDepollutionList: ['123'] } });
  expect(progress.some((value) => value > 0 && value < 100)).toBe(true);
  expect(progress.at(-1)).toBe(100);
  expect(terminate).toHaveBeenCalledTimes(failure === 'unavailable' ? 0 : 1);
});

it('discards a pending local read when cancelled', async () => {
  vi.stubGlobal('Worker', undefined);
  const file = new File([xml], 'test.xml');
  const chunk = file.slice();
  let finishRead!: (bytes: ArrayBuffer) => void;
  const reading = new Promise<void>((started) => {
    chunk.arrayBuffer = () =>
      new Promise((resolve) => {
        finishRead = resolve;
        started();
      });
  });
  file.slice = () => chunk;
  const report = vi.fn();
  const cancel = startFileAnalysis(file, report);
  await reading;
  cancel();
  finishRead(await file.arrayBuffer());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(report).toHaveBeenCalledExactlyOnceWith({ type: 'progress', percent: 0 });
});
