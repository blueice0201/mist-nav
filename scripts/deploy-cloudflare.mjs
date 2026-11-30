import { spawnSync } from "node:child_process";
import { cleanupGeneratedWranglerConfig, ensureWranglerConfig } from "./ensure-wrangler-config.mjs";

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
  run("npx", ["opennextjs-cloudflare", "deploy"]);
} finally {
  if (configState?.generated) cleanupGeneratedWranglerConfig();
}
