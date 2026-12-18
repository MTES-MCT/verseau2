import { z } from 'zod';

const rejectionResponse = z.object({ errors: z.array(z.object({ code: z.string(), message: z.string() })) });

export type RejectionError = z.infer<typeof rejectionResponse>['errors'][number];

export function getResponseMediaType(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
}

export async function discardResponse(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

export async function readRejectionDetails(
  response: Response,
): Promise<{ errors: RejectionError[]; remoteError?: string }> {
  const body = (await response.text().catch(() => '')).trim();
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    payload = getResponseMediaType(response) === 'text/plain' && !body.startsWith('<') ? body : null;
  }
  const result = rejectionResponse.safeParse(payload);
  if (result.success && result.data.errors.length) {
    return result.data;
  }
  const { detail, message, error_description, error, title } = (payload ?? {}) as Record<string, unknown>;
  const remoteError = [payload, detail, message, error_description, error, title].find(
    (value): value is string => typeof value === 'string' && !!value.trim(),
  );
  return { errors: [], remoteError: remoteError?.slice(0, 1024) };
}
