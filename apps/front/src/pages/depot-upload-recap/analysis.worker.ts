import { analyseFile, type AnalysisMessage } from './analyseFile';

function send(message: AnalysisMessage) {
  self.postMessage(message);
}

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const result = await analyseFile(data, (percent) => send({ type: 'progress', percent }));
    send({ type: 'success', result });
  } catch {
    send({ type: 'error' });
  }
};
