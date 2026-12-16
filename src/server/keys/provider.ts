import { configuredValue, deployTarget, requiredBinding } from "../runtime";
import { CloudflareKeyProvider, type CloudflareKeyBindings } from "./cloudflare";
export type { CloudflareKeyBindings } from "./cloudflare";
import type { KeyProvider } from "./types";

const state = globalThis as typeof globalThis & { mistKeyProvider?: KeyProvider; mistKeyBindings?: CloudflareKeyBindings };

export function configureKeyBindings(bindings: CloudflareKeyBindings) {
  state.mistKeyBindings = bindings;
  state.mistKeyProvider = undefined;
}

export async function getKeyProvider(bindings?: CloudflareKeyBindings): Promise<KeyProvider> {
  if (bindings) configureKeyBindings(bindings);
  if (state.mistKeyProvider) return state.mistKeyProvider;
  if (deployTarget() === "cloudflare" || configuredValue("KEY_DRIVER") === "cloudflare") {
    state.mistKeyProvider = new CloudflareKeyProvider(state.mistKeyBindings ?? {
      PASSWORD_RESET_KEY: requiredBinding(state.mistKeyBindings, "PASSWORD_RESET_KEY"),
      SESSION_WRAP_KEY: requiredBinding(state.mistKeyBindings, "SESSION_WRAP_KEY"),
    });
  } else {
    const { LocalKeyProvider } = await import("./local");
    state.mistKeyProvider = new LocalKeyProvider();
  }
  return state.mistKeyProvider;
}


