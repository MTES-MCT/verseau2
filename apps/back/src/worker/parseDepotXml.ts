import type { S3 } from '@infra/s3/s3';
import { parseScenarioAssainissementXml } from '@lib/parser';

export async function parseDepotXml(s3: S3, path: string) {
  const { stream, size } = await s3.downloadStream(path);
  try {
    // Node's decoder retains incomplete UTF-8 characters across S3 chunks.
    const parsed = await parseScenarioAssainissementXml(stream.setEncoding('utf8'));
    return { parsed, size };
  } finally {
    stream.destroy();
  }
}
