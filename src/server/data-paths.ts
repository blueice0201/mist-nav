import { dirname, resolve } from "node:path";

export const KEYS_DIRECTORY = "keys";

export function databasePath() {
  return resolve(/* turbopackIgnore: true */ process.env.DATABASE_PATH || "data/mist.db");
}

export function dataDirectory() {
  return dirname(databasePath());
}

export function keysDirectory() {
  return resolve(dataDirectory(), KEYS_DIRECTORY);
}

export function attachmentsDirectory() {
  return resolve(/* turbopackIgnore: true */ process.env.ATTACHMENTS_PATH || resolve(dataDirectory(), "attachments"));
}
