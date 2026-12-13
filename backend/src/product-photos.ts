import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import sharp from "sharp";
import { AuthError } from "./workspace-auth.js";
import type { Id } from "./workspace-data.js";

export const MAX_PRODUCT_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_UPLOAD_TTL_SECONDS = 300;
export const PHOTO_VIEW_TTL_SECONDS = 60;
export const DEFAULT_B2_ENDPOINT = "https://s3.us-east-005.backblazeb2.com";
export const DEFAULT_B2_REGION = "us-east-005";

export type AllowedPhotoMime = "image/jpeg" | "image/png" | "image/webp";

const MIME_TO_EXT: Record<AllowedPhotoMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const FORMAT_TO_MIME: Record<string, AllowedPhotoMime> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export type StoredProductPhoto = {
  key: string;
  versionId: string;
};

export type ProductPhotoUploadDoc = {
  _id: string;
  shopId: Id;
  pendingKey: string;
  contentType: AllowedPhotoMime;
  declaredSize: number;
  status: "pending" | "consumed";
  productId?: Id;
  finalKey?: string;
  createdAt: Date;
  expiresAt: Date;
  consumedAt?: Date;
};

export type B2Config = {
  bucket: string;
  endpoint: string;
  region: string;
  keyId: string;
  applicationKey: string;
};

export type ProductPhotoStore = {
  isConfigured(): boolean;
  createPresignedPut(key: string, contentType: AllowedPhotoMime, expiresInSeconds?: number): Promise<string>;
  getObjectBytes(key: string, maxBytes?: number): Promise<{ bytes: Buffer; versionId?: string }>;
  putFinalObject(key: string, bytes: Buffer, contentType: AllowedPhotoMime): Promise<{ versionId: string }>;
  createPresignedGet(key: string, versionId?: string, expiresInSeconds?: number): Promise<string>;
  deleteObject(key: string, versionId?: string): Promise<void>;
};

export function readB2Config(): B2Config | undefined {
  const bucket = process.env.B2_BUCKET?.trim();
  const endpoint = (process.env.B2_ENDPOINT?.trim() || DEFAULT_B2_ENDPOINT).replace(/\/+$/, "");
  const region = process.env.B2_REGION?.trim() || DEFAULT_B2_REGION;
  const keyId = process.env.B2_KEY_ID?.trim();
  const applicationKey = process.env.B2_APPLICATION_KEY?.trim();
  if (!bucket || !keyId || !applicationKey) return undefined;
  return { bucket, endpoint, region, keyId, applicationKey };
}

export function getB2EndpointOrigin(): string {
  const raw = process.env.B2_ENDPOINT?.trim() || DEFAULT_B2_ENDPOINT;
  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_B2_ENDPOINT;
  }
}

export function photoExtension(mime: AllowedPhotoMime): string {
  return MIME_TO_EXT[mime];
}

export function isAllowedPhotoMime(value: unknown): value is AllowedPhotoMime {
  return value === "image/jpeg" || value === "image/png" || value === "image/webp";
}

export function pendingPhotoKey(shopId: Id, uploadId: string, mime: AllowedPhotoMime): string {
  return `pending/${shopId.toHexString()}/${uploadId}.${photoExtension(mime)}`;
}

export function finalPhotoKey(shopId: Id, productId: Id, mime: AllowedPhotoMime): string {
  return `shops/${shopId.toHexString()}/products/${productId.toHexString()}/${randomUUID()}.${photoExtension(mime)}`;
}

export function createB2S3Client(config: B2Config): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.keyId,
      secretAccessKey: config.applicationKey,
    },
    // Avoid injecting x-amz-checksum-* query params into browser presigned PUTs.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

async function readStreamWithLimit(body: unknown, maxBytes: number): Promise<Buffer> {
  if (!body || typeof body !== "object") {
    throw new AuthError(422, "PHOTO_UPLOAD_MISSING", "Uploaded photo could not be read from storage.");
  }
  const readable = body as AsyncIterable<Uint8Array>;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const rawChunk of readable) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new AuthError(422, "PHOTO_TOO_LARGE", "Product photo must be 5 MB or smaller.");
    }
    chunks.push(chunk);
  }
  if (total === 0) {
    throw new AuthError(422, "PHOTO_EMPTY", "The uploaded photo file is empty.");
  }
  return Buffer.concat(chunks, total);
}

/**
 * Fully decode image bytes using sharp/libvips to verify format (JPEG, PNG, WebP),
 * dimensions, and stream integrity rather than trusting headers or magic bytes.
 */
export async function validateDecodedImage(bytes: Buffer): Promise<{
  contentType: AllowedPhotoMime;
  width: number;
  height: number;
}> {
  if (bytes.byteLength === 0) {
    throw new AuthError(422, "PHOTO_EMPTY", "The uploaded photo file is empty.");
  }
  if (bytes.byteLength > MAX_PRODUCT_PHOTO_BYTES) {
    throw new AuthError(422, "PHOTO_TOO_LARGE", "Product photo must be 5 MB or smaller.");
  }

  try {
    const image = sharp(bytes, { limitInputPixels: 25_000_000, failOn: "error" });
    const meta = await image.metadata();
    const contentType = meta.format ? FORMAT_TO_MIME[meta.format] : undefined;
    if (!contentType || !meta.width || !meta.height || meta.width < 1 || meta.height < 1) {
      throw new AuthError(422, "INVALID_PHOTO", "Upload a valid JPEG, PNG, or WebP image.");
    }
    // Decode the image bitstream to reject corrupt/truncated files disguised with valid headers.
    await image.stats();
    return { contentType, width: meta.width, height: meta.height };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError(422, "INVALID_PHOTO", "The uploaded file is not a valid JPEG, PNG, or WebP image.");
  }
}

export function createB2ProductPhotoStore(): ProductPhotoStore {
  let cached: { key: string; config: B2Config; client: S3Client } | undefined;

  function resolveClient(): { config: B2Config; client: S3Client } {
    const config = readB2Config();
    if (!config) {
      throw new AuthError(503, "PHOTO_STORAGE_UNAVAILABLE", "Product photo storage is not configured.");
    }
    const cacheKey = `${config.bucket}|${config.endpoint}|${config.region}|${config.keyId}`;
    if (!cached || cached.key !== cacheKey) {
      cached = { key: cacheKey, config, client: createB2S3Client(config) };
    }
    return { config: cached.config, client: cached.client };
  }

  return {
    isConfigured() {
      return Boolean(readB2Config());
    },

    async createPresignedPut(key, contentType, expiresInSeconds = PHOTO_UPLOAD_TTL_SECONDS) {
      const { config, client } = resolveClient();
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ContentType: contentType,
      });
      return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
    },

    async getObjectBytes(key, maxBytes = MAX_PRODUCT_PHOTO_BYTES) {
      const { config, client } = resolveClient();
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
        if (typeof result.ContentLength === "number" && result.ContentLength > maxBytes) {
          throw new AuthError(422, "PHOTO_TOO_LARGE", "Product photo must be 5 MB or smaller.");
        }
        const bytes = await readStreamWithLimit(result.Body, maxBytes);
        return { bytes, ...(result.VersionId && { versionId: result.VersionId }) };
      } catch (error) {
        if (error instanceof AuthError) throw error;
        const name = error instanceof Error ? error.name : "";
        if (name === "NoSuchKey" || name === "NotFound") {
          throw new AuthError(422, "PHOTO_UPLOAD_MISSING", "Uploaded photo was not found. Please upload it again.");
        }
        throw new AuthError(503, "PHOTO_STORAGE_UNAVAILABLE", "Could not verify uploaded photo right now. Try again.");
      }
    },

    async putFinalObject(key, bytes, contentType) {
      const { config, client } = resolveClient();
      const result = await client.send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        Body: bytes,
        ContentType: contentType,
      }));
      return { versionId: result.VersionId ?? "" };
    },

    async createPresignedGet(key, versionId, expiresInSeconds = PHOTO_VIEW_TTL_SECONDS) {
      const { config, client } = resolveClient();
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(versionId && { VersionId: versionId }),
      });
      return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
    },

    async deleteObject(key, versionId) {
      const { config, client } = resolveClient();
      await client.send(new DeleteObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(versionId && { VersionId: versionId }),
      }));
    },
  };
}
