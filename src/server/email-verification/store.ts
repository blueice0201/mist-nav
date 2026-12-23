import { getDatabase, type DatabaseBindings } from "../db/provider";
import { createEmailVerificationStore, type EmailVerificationStore } from "./types";

const state = globalThis as typeof globalThis & { mistEmailVerificationStore?: EmailVerificationStore; mistEmailVerificationStoreSource?: unknown };

export async function getEmailVerificationStore(bindings?: DatabaseBindings) {
  const database = await getDatabase(bindings);
  if (state.mistEmailVerificationStore && state.mistEmailVerificationStoreSource === database) return state.mistEmailVerificationStore;
  state.mistEmailVerificationStore = createEmailVerificationStore(database);
  state.mistEmailVerificationStoreSource = database;
  return state.mistEmailVerificationStore;
}
