import { Inject, Injectable } from '@nestjs/common';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { addAbortSignal, Readable } from 'node:stream';
import { S3 } from './s3';
export const S3_CLIENT = Symbol('S3_CLIENT');

@Injectable()
export class S3Service implements S3 {
  private readonly bucket: string;

  constructor(
    bucket: string,
    @Inject(S3_CLIENT) private readonly s3Client: S3Client,
    private readonly uploadClient: S3Client = s3Client,
  ) {
    this.bucket = bucket;
  }

  async upload(key: string, body: Buffer | Uint8Array | string, contentType?: string): Promise<void> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    });

    await this.s3Client.send(command);
  }

  async uploadStream(key: string, body: Readable, contentType: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    // Keep at most one part in flight and wait for an in-flight S3 write to settle before retrying.
    await new Upload({
      client: this.s3Client,
      params: { Bucket: this.bucket, Key: key, Body: addAbortSignal(signal, body), ContentType: contentType },
      queueSize: 1,
    }).done();
    signal.throwIfAborted();
  }

  async createUploadUrl(key: string, expiresIn: number, size: number): Promise<string> {
    return getSignedUrl(
      this.uploadClient,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: 'application/xml',
        ContentLength: size,
      }),
      { expiresIn, signableHeaders: new Set(['content-type', 'content-length']) },
    );
  }

  async head(key: string): Promise<{ size: number; contentType?: string; etag: string } | null> {
    try {
      const result = await this.s3Client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      if (result.ContentLength === undefined || !result.ETag) {
        throw new Error('Missing S3 object metadata');
      }
      return { size: result.ContentLength, contentType: result.ContentType, etag: result.ETag };
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  async copy(sourceKey: string, destinationKey: string, etag: string): Promise<void> {
    await this.s3Client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        Key: destinationKey,
        CopySource: `${this.bucket}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`,
        CopySourceIfMatch: etag,
      }),
    );
  }

  async delete(key: string, signal?: AbortSignal): Promise<void> {
    await this.s3Client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: signal });
  }

  async download(key: string): Promise<Buffer> {
    const { stream } = await this.downloadStream(key);
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : new Uint8Array(chunk));
    }
    return Buffer.concat(chunks);
  }

  async downloadStream(key: string, signal?: AbortSignal): Promise<{ stream: Readable; size: number }> {
    const response = await this.s3Client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      abortSignal: signal,
    });
    if (!(response.Body instanceof Readable)) {
      throw new Error('Unexpected response body type');
    }
    const stream = response.Body;
    const size = response.ContentLength;
    if (size === undefined || !Number.isSafeInteger(size) || size < 0) {
      stream.destroy();
      throw new Error('Missing or invalid S3 content length');
    }
    if (signal) {
      addAbortSignal(signal, stream);
    }
    return { stream, size };
  }
}
