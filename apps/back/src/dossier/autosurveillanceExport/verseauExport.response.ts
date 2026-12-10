import { z } from 'zod';

const MAX_RESPONSE_TEXT_BYTES = 16 * 1024;
const MAX_REJECTION_REASON_LENGTH = 500;

const rejectionStatusResponse = z.object({
  exportId: z.uuid(),
  status: z.string().regex(/^[A-Z][A-Z0-9_]{0,49}$/),
  timestamp: z.iso.datetime({ local: true, offset: true }).max(40),
});
type RejectionDetails = { reason?: string; upstream?: z.infer<typeof rejectionStatusResponse> };

export function getResponseMediaType(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
}

export async function readResponseText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of readResponseBody(response, MAX_RESPONSE_TEXT_BYTES)) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function discardResponse(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

export async function* readResponseBody(response: Response, maxBytes: number): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Empty export response');
  }
  let bytes = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        throw new Error('Export response too large');
      }
      yield chunk.value;
    }
    if (bytes === 0) {
      throw new Error('Empty export response');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function readRejectionDetails(response: Response, apiKey: string): Promise<RejectionDetails> {
  const redactApiKey = (value: string) => value.replaceAll(apiKey, '[masqué]');
  try {
    const body = await readResponseText(response);
    let reason: string | undefined;
    let upstream: RejectionDetails['upstream'];
    if (getResponseMediaType(response) === 'text/plain') {
      reason = body;
    } else {
      const payload: unknown = JSON.parse(body);
      reason = parseRejectionReason(payload);
      const status = rejectionStatusResponse.safeParse(payload);
      if (status.success) {
        upstream = {
          exportId: redactApiKey(status.data.exportId),
          status: redactApiKey(status.data.status),
          timestamp: redactApiKey(status.data.timestamp),
        };
      }
    }
    const sanitizedReason = redactApiKey(reason ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_REJECTION_REASON_LENGTH);
    return { reason: sanitizedReason || undefined, upstream };
  } catch {
    // An unreadable error body must not change how a rejected export is handled.
    return {};
  }
}

function parseRejectionReason(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) {
    return undefined;
  }
  const { errors, detail, message, title, error } = payload as Record<string, unknown>;
  if (Array.isArray(errors)) {
    const reasons = errors.flatMap((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) {
        return [];
      }
      const { code, message } = entry as Record<string, unknown>;
      const reason = [code, message]
        .filter(isNonBlankText)
        .map((text) => text.trim())
        .join(': ');
      return reason ? [reason] : [];
    });
    if (reasons.length > 0) {
      return reasons.join('; ');
    }
  }
  return [detail, message, title, error].find(isNonBlankText);
}

function isNonBlankText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
