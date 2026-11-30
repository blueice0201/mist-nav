import type { ObjectStorage, StorageBody, StorageRange, StoredObject, StoredObjectMetadata } from "./types";
import { storageKey } from "./types";

export const CLOUDFLARE_KV_FILE_SIZE = 20 * 1024 * 1024;
const METADATA_PREFIX = "__mist_attachment_meta__/";

type KVValueType = "text" | "json" | "arrayBuffer" | "stream";

export type KVAttachmentMetadata = {
  contentType: string;
  size: number;
  etag?: string;
  uploadedAt: string;
};

export interface KVNamespaceLike {
  put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>, options?: { metadata?: KVAttachmentMetadata }): Promise<void>;
  get(key: string, options?: { type?: KVValueType }): Promise<string | ArrayBuffer | ReadableStream<Uint8Array> | null>;
  getWithMetadata<T = unknown>(key: string, options?: { type?: KVValueType }): Promise<{ value: string | ArrayBuffer | ReadableStream<Uint8Array> | null; metadata: T | null }>;
  delete(key: string): Promise<boolean | void>;
}

function metadataKey(key: string) {
  return `${METADATA_PREFIX}${storageKey(key)}`;
}

function bodyStream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function bodyBytes(body: StorageBody): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof ReadableStream) {
    return new Uint8Array(await new Response(body).arrayBuffer());
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    const value = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    total += value.byteLength;
    chunks.push(value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function asMetadata(value: unknown): KVAttachmentMetadata | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<KVAttachmentMetadata>;
  const size = candidate.size;
  if (typeof candidate.contentType !== "string" || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return null;
  return {
    contentType: candidate.contentType,
    size,
    etag: typeof candidate.etag === "string" ? candidate.etag : undefined,
    uploadedAt: typeof candidate.uploadedAt === "string" ? candidate.uploadedAt : new Date().toISOString(),
  };
}

function parseMetadata(value: string | null) {
  if (!value) return null;
  try {
    return asMetadata(JSON.parse(value));
  } catch {
    return null;
  }
}

function objectMetadata(key: string, metadata: KVAttachmentMetadata): StoredObjectMetadata {
  return {
    key,
    size: metadata.size,
    contentType: metadata.contentType || "application/octet-stream",
    etag: metadata.etag,
    lastModified: new Date(metadata.uploadedAt),
  };
}

export class KVObjectStorage implements ObjectStorage {
  constructor(private readonly namespace: KVNamespaceLike) {}

  async put(input: { key: string; body: StorageBody; contentType: string; size?: number }) {
    const key = storageKey(input.key);
    const bytes = await bodyBytes(input.body);
    if (bytes.byteLength > CLOUDFLARE_KV_FILE_SIZE) {
      throw new Error("单个附件不能超过 20MB");
    }
    if (input.size !== undefined && input.size !== bytes.byteLength) {
      throw new Error("附件大小校验失败");
    }
    const metadata: KVAttachmentMetadata = {
      contentType: input.contentType || "application/octet-stream",
      size: bytes.byteLength,
      uploadedAt: new Date().toISOString(),
    };
    await this.namespace.put(key, bytes, { metadata });
    await this.namespace.put(metadataKey(key), JSON.stringify(metadata));
  }

  async get(key: string, range?: StorageRange): Promise<StoredObject | null> {
    const safe = storageKey(key);
    const [stored, metadataValue] = await Promise.all([
      range?.start === undefined && range?.end === undefined
        ? this.namespace.getWithMetadata<KVAttachmentMetadata>(safe, { type: "stream" })
        : this.namespace.getWithMetadata<KVAttachmentMetadata>(safe, { type: "arrayBuffer" }),
      this.namespace.get(metadataKey(safe), { type: "text" }),
    ]);
    if (!stored.value) return null;
    const metadata = parseMetadata(typeof metadataValue === "string" ? metadataValue : null)
      ?? asMetadata(stored.metadata);
    if (!metadata) return null;
    const base = objectMetadata(safe, metadata);
    if (range?.start === undefined && range?.end === undefined) {
      if (!(stored.value instanceof ReadableStream)) return null;
      return { ...base, body: stored.value };
    }
    if (!(stored.value instanceof ArrayBuffer)) return null;
    const bytes = new Uint8Array(stored.value);
    const start = Math.max(0, range?.start ?? 0);
    const end = Math.min(bytes.byteLength - 1, range?.end ?? bytes.byteLength - 1);
    if (bytes.byteLength > 0 && start > end) return null;
    const content = bytes.byteLength === 0 ? bytes : bytes.subarray(start, end + 1);
    return { ...base, body: bodyStream(content) };
  }

  async head(key: string): Promise<StoredObjectMetadata | null> {
    const safe = storageKey(key);
    const metadataValue = await this.namespace.get(metadataKey(safe), { type: "text" });
    const metadata = parseMetadata(typeof metadataValue === "string" ? metadataValue : null);
    if (!metadata) return null;
    return objectMetadata(safe, metadata);
  }

  async delete(key: string) {
    const safe = storageKey(key);
    await Promise.all([this.namespace.delete(safe), this.namespace.delete(metadataKey(safe))]);
  }
}

export function kvMetadataKey(key: string) {
  return metadataKey(key);
}



