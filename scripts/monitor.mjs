import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Keep database, attachment and mail-key paths identical to the web process.
// A scheduled monitor must never swap the live database out from under the web
// process while a staged sync package is waiting for the next web restart.
process.env.MIST_DISABLE_SYNC_APPLY = "true";
process.env.DATABASE_PATH = resolve(process.env.DATABASE_PATH || "data/mist.db");
if (process.env.ATTACHMENTS_PATH) process.env.ATTACHMENTS_PATH = resolve(process.env.ATTACHMENTS_PATH);
if (!existsSync(new URL("../.jobs/server/monitor-cli.js", import.meta.url))) {
  console.error("检测命令尚未构建，请先运行 npm run build。");
  process.exit(1);
}
await import("../.jobs/server/monitor-cli.js");
