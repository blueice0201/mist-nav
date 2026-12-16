import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { dataDirectory, KEYS_DIRECTORY } from "../data-paths";
import type { KeyProvider } from "./types";
import { assertKey } from "./types";

async function readOrCreate(filename: string, legacy: string) {
  for (const path of [filename, join(dataDirectory(), legacy)]) {
    try { return assertKey(await readFile(path), filename); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const key = randomBytes(32);
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  try { await writeFile(filename, key, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  key.fill(0);
  return assertKey(await readFile(filename), filename);
}

export class LocalKeyProvider implements KeyProvider {
  async getPasswordResetKey() {
    return readOrCreate(join(dataDirectory(), KEYS_DIRECTORY, ".password-reset-key"), ".password-reset-key");
  }

  async getSessionWrapKey() {
    return readOrCreate(join(dataDirectory(), KEYS_DIRECTORY, ".session-wrap-key"), ".session-wrap-key");
  }

  async getMailSettingsKey() {
    return readOrCreate(join(dataDirectory(), KEYS_DIRECTORY, ".mail-key"), ".mail-key");
  }
}
