import { z } from 'zod';

const rejectionResponse = z.object({
  uuid: z.uuid(),
  timestamp: z.string(),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
});

export type RejectionError = z.infer<typeof rejectionResponse>['errors'][number];

export function getResponseMediaType(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
}

export async function discardResponse(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

export async function readRejectionDetails(response: Response, apiKey: string): Promise<RejectionError[]> {
  try {
    const payload: unknown = JSON.parse(await response.text());
    return rejectionResponse.parse(payload).errors.map(({ code, message }) => ({
      code,
      message: message.replaceAll(apiKey, '[masqué]'),
    }));
  } catch {
    // An unreadable error body must not change how a rejected export is handled.
    return [];
  }
}
