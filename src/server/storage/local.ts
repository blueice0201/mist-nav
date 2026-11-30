import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, stat, unlink, rename, open, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import type { ObjectStorage, StorageBody, StorageRange, StoredObject, StoredObjectMetadata } from "./types";
import { storageKey } from "./types";

async function writeBody(filename: string, body: StorageBody) {
  if (body instanceof Uint8Array) {
    await open(filename, "wx").then(async (handle) => {
      try { await handle.writeFile(body); }
      finally { await handle.close(); }
    });
    return;
  }
  const input = body instanceof ReadableStream
    ? Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>)
    : Readable.from(body);
  await pipeline(input, createWriteStream(filename, { flags: "wx", mode: 0o600 }));
}

function bodyStream(data: Uint8Array) {
  return Readable.toWeb(Readable.from([data])) as ReadableStream<Uint8Array>;
}

export class LocalObjectStorage implements ObjectStorage {
  private filename(key: string) {
    const safe = storageKey(key);
    const filename = resolve(this.root, safe);
    const root = resolve(this.root);
    const outside = relative(root, filename).startsWith("..") || relative(root, filename).includes(":");
    if (outside) throw new Error("Invalid storage key");
    return filename;
  }

  constructor(private readonly root: string, private readonly metadataRoot = `${root}.metadata`) {}

  private metadataFilename(key: string) {
    const safe = storageKey(key);
    return resolve(this.metadataRoot, `${safe}.json`);
  }

  private async readMetadata(key: string, size: number, modified: Date): Promise<StoredObjectMetadata> {
    try {
      const value = JSON.parse(await readFile(this.metadataFilename(key), "utf8")) as { contentType?: string };
      return { key, size, contentType: value.contentType || "application/octet-stream", lastModified: modified };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      return { key, size, contentType: "application/octet-stream", lastModified: modified };
    }
  }

  async put(input: { key: string; body: StorageBody; contentType: string; size?: number }) {
    const key = storageKey(input.key);
    const filename = this.filename(key);
    await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
    const temporary = `${filename}.${process.pid}.${Date.now()}.tmp`;
    const metadataFilename = this.metadataFilename(key);
    const metadataTemporary = `${metadataFilename}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeBody(temporary, input.body);
      await mkdir(dirname(metadataFilename), { recursive: true, mode: 0o700 });
      await writeFile(metadataTemporary, JSON.stringify({ contentType: input.contentType }), { flag: "wx", mode: 0o600 });
      await rename(temporary, filename);
      await rename(metadataTemporary, metadataFilename);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      await unlink(metadataTemporary).catch(() => {});
      throw error;
    }
  }

  async get(key: string, range?: StorageRange): Promise<StoredObject | null> {
    const safe = storageKey(key);
    const filename = this.filename(safe);
    let info;
    try { info = await stat(filename); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!info.isFile()) return null;
    const start = Math.max(0, range?.start ?? 0);
    const end = Math.min(info.size - 1, range?.end ?? info.size - 1);
    if (info.size > 0 && start > end) return null;
    const data = await readFile(filename);
    const content = info.size ? data.subarray(start, end + 1) : data;
    const metadata = await this.readMetadata(safe, info.size, info.mtime);
    return { ...metadata, size: content.length, etag: createHash("sha256").update(data).digest("hex"), body: bodyStream(content) };
  }

  async head(key: string): Promise<StoredObjectMetadata | null> {
    const safe = storageKey(key);
    const filename = this.filename(safe);
    try {
      const info = await stat(filename);
      if (!info.isFile()) return null;
      return this.readMetadata(safe, info.size, info.mtime);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string) {
    const filename = this.filename(key);
    await unlink(filename).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    await unlink(this.metadataFilename(key)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
  }
}
