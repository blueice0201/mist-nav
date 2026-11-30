import { D1DatabaseAdapter } from "../db/d1";
import type { D1DatabaseLike } from "../db/types";
import { pruneExpiredNoteLinks, runSiteChecks } from "../monitor-batch";
import { runMonitorTasks, type MonitorTask } from "../monitor-plan";
import { requiredBinding } from "../runtime";
import { probeCloudflareSite } from "./probe-site";

const cloudflareLock = { busy: "skip" as const, leaseMs: 600000 };

export async function runCloudflareMonitorTask(task: MonitorTask, env: { DB?: D1DatabaseLike }) {
  if (task === "certificates") return { checked: 0, abnormal: 0, skipped: true };
  const database = new D1DatabaseAdapter(requiredBinding<D1DatabaseLike>(env, "DB"));
  if (task === "sites") return runSiteChecks(database, { ...cloudflareLock, probe: probeCloudflareSite });
  return pruneExpiredNoteLinks(database, Date.now(), cloudflareLock);
}

export function runCloudflareMonitors(env: { DB?: D1DatabaseLike }) {
  return runMonitorTasks("cloudflare", (task) => runCloudflareMonitorTask(task, env));
}
