import type { Response } from 'express';
import { PassThrough } from 'node:stream';
import { sendDepotDownload } from './depotDownload';

it('aborts the S3 request and destroys its stream on client disconnect', async () => {
  const stream = new PassThrough();
  const output = Object.assign(new PassThrough(), {
    attachment: jest.fn().mockReturnThis(),
    type: jest.fn().mockReturnThis(),
    set: jest.fn(),
  });
  let signal: AbortSignal | undefined;
  const sent = sendDepotDownload(
    output as unknown as Response,
    (requestSignal) => {
      signal = requestSignal;
      return Promise.resolve({ stream, size: 1024, filename: 'test.xml' });
    },
    'application/xml',
  );
  output.once('data', () => output.destroy());
  stream.write(Buffer.from('first chunk'));
  await sent;
  expect(signal?.aborted).toBe(true);
  expect(stream.destroyed).toBe(true);
});
