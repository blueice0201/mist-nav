import { spawnSync } from "node:child_process";
import { cleanupGeneratedWranglerConfig, ensureWranglerConfig } from "./ensure-wrangler-config.mjs";
import { applyRemoteD1Schema } from "./migrate-d1.mjs";

const env = { ...process.env, DEPLOY_TARGET: "cloudflare" };

const run = (command, args) => {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env,
    shell: process.platform === "win32",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with status ${result.status ?? "unknown"}.`);
  }
};

let configState;
try {
  configState = ensureWranglerConfig();
  applyRemoteD1Schema({ configPath: configState.configPath });
  run("npx", ["next", "build"]);
  run("npx", ["opennextjs-cloudflare", "build"]);
} catch (error) {
  if (configState?.generated) cleanupGeneratedWranglerConfig();
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
