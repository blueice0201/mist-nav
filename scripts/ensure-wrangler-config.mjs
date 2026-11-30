import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const projectRoot = resolve(process.cwd());
const generatedConfigPath = resolve(projectRoot, "wrangler.jsonc");
const generatedMarkerPath = resolve(projectRoot, ".wrangler", "cloudflare-config-generated.json");
const configCandidates = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];

function existingWranglerConfig() {
  return configCandidates
    .map((name) => resolve(projectRoot, name))
    .find((path) => existsSync(path));
}

function envValue(name) {
  return process.env[name] ?? process.env[`CLOUDFLARE_${name}`];
}

function requiredEnv(name) {
  const value = envValue(name)?.trim();
  if (!value) {
    throw new Error(
      `Missing ${name}. Set ${name} in the build environment or provide a local wrangler configuration file.`,
    );
  }
  return value;
}

function readGeneratedMarker() {
  if (!existsSync(generatedMarkerPath)) return false;
  try {
    const marker = JSON.parse(readFileSync(generatedMarkerPath, "utf8"));
    return marker.generatedConfig === "wrangler.jsonc";
  } catch {
    return false;
  }
}

function writeGeneratedMarker() {
  mkdirSync(resolve(projectRoot, ".wrangler"), { recursive: true });
  writeFileSync(
    generatedMarkerPath,
    `${JSON.stringify({ generatedConfig: "wrangler.jsonc" }, null, 2)}\n`,
    "utf8",
  );
}

function loadTemplate() {
  const templatePath = resolve(projectRoot, "wrangler.example.jsonc");
  if (!existsSync(templatePath)) {
    throw new Error(`Missing Wrangler template: ${templatePath}`);
  }

  try {
    return JSON.parse(readFileSync(templatePath, "utf8"));
  } catch (error) {
    throw new Error(`Unable to parse ${templatePath} as JSON: ${error.message}`);
  }
}

export function ensureWranglerConfig() {
  const existing = existingWranglerConfig();
  if (existing) {
    return {
      configPath: existing,
      generated: existing === generatedConfigPath && readGeneratedMarker(),
    };
  }

  const config = loadTemplate();
  const d1Binding = config.d1_databases?.[0];
  const kvBinding = config.kv_namespaces?.[0];
  if (!d1Binding || !kvBinding) {
    throw new Error("wrangler.example.jsonc must define the first D1 and KV bindings.");
  }

  d1Binding.database_id = requiredEnv("D1_DATABASE_ID");
  kvBinding.id = requiredEnv("KV_NAMESPACE_ID");

  const workerName = envValue("WORKER_NAME")?.trim();
  const databaseName = envValue("D1_DATABASE_NAME")?.trim();
  if (workerName) config.name = workerName;
  if (databaseName) d1Binding.database_name = databaseName;

  writeFileSync(generatedConfigPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  writeGeneratedMarker();

  return { configPath: generatedConfigPath, generated: true };
}

export function cleanupGeneratedWranglerConfig() {
  if (!readGeneratedMarker()) return false;
  rmSync(generatedConfigPath, { force: true });
  rmSync(generatedMarkerPath, { force: true });
  return true;
}
