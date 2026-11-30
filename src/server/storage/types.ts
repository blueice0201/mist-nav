export type StorageBody = Uint8Array | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

export type StorageRange = { start?: number; end?: number };

export interface StoredObjectMetadata {
  key: string;
  size: number;
  contentType: string;
  etag?: string;
  lastModified?: Date;
}

export interface StoredObject extends StoredObjectMetadata {
  body: ReadableStream<Uint8Array>;
}

export interface ObjectStorage {
  put(input: { key: string; body: StorageBody; contentType: string; size?: number }): Promise<void>;
  get(key: string, range?: StorageRange): Promise<StoredObject | null>;
  head(key: string): Promise<StoredObjectMetadata | null>;
  delete(key: string): Promise<void>;
}

export function storageKey(value: string) {
  const key = value.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!key || key.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Invalid storage key");
  return key;
}
