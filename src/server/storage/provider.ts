import { configuredValue, deployTarget, requiredBinding } from "../runtime";
import { KVObjectStorage, type KVNamespaceLike } from "./kv";
import type { ObjectStorage } from "./types";

export type StorageBindings = { ATTACHMENTS_KV?: KVNamespaceLike } & Record<string, unknown>;
const state = globalThis as typeof globalThis & { mistObjectStorage?: ObjectStorage; mistStorageBindings?: StorageBindings };

export function configureStorageBindings(bindings: StorageBindings) {
  state.mistStorageBindings = bindings;
  state.mistObjectStorage = undefined;
}

export async function getObjectStorage(bindings?: StorageBindings): Promise<ObjectStorage> {
  if (bindings) configureStorageBindings(bindings);
  if (state.mistObjectStorage) return state.mistObjectStorage;
  if (deployTarget() === "cloudflare" || configuredValue("STORAGE_DRIVER") === "kv") {
    const namespace = requiredBinding<KVNamespaceLike>(state.mistStorageBindings, "ATTACHMENTS_KV");
    state.mistObjectStorage = new KVObjectStorage(namespace);
  } else {
    const [{ LocalObjectStorage }, { attachmentsDirectory }] = await Promise.all([import("./local"), import("../data-paths")]);
    state.mistObjectStorage = new LocalObjectStorage(attachmentsDirectory());
  }
  return state.mistObjectStorage;
}
