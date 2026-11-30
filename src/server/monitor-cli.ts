import { deployTarget } from "./runtime";
import { cloudflareCertificateChecksDisabled, monitorTaskNames, monitorTasksFor, runMonitorTasks, type MonitorTask } from "./monitor-plan";

function isTask(value: string): value is MonitorTask {
  return (monitorTaskNames as readonly string[]).includes(value);
}

async function runTask(task: MonitorTask) {
  const target = deployTarget();
  if (!monitorTasksFor(target).includes(task)) throw new Error(cloudflareCertificateChecksDisabled);
  if (target === "cloudflare") {
    const { runCloudflareMonitorTask } = await import("./cloudflare/monitor-tasks");
    return runCloudflareMonitorTask(task, {});
  }
  const monitor = await import("./monitor");
  if (task === "sites") return monitor.monitorSites();
  if (task === "note-links") return monitor.pruneNoteLinks();
  return monitor.monitorCertificates();
}

async function main() {
  const command = process.argv[2];
  if (command) {
    if (!isTask(command)) throw new Error("用法：node scripts/monitor.mjs [certificates|sites|note-links]；不带参数时按部署方式运行全部检测");
    const result = await runTask(command);
    console.log(JSON.stringify({ task: command, module: command, ...result }));
    if ("notificationErrors" in result && result.notificationErrors) process.exitCode = 1;
    return;
  }
  const target = deployTarget();
  const results = await runMonitorTasks(target, runTask);
  console.log(JSON.stringify({ target, results }));
  if (results.some((item) => !item.ok || item.notificationErrors)) process.exitCode = 1;
}

main().catch((error) => { console.error(error instanceof Error ? error.message : "检测任务失败"); process.exitCode = 1; })
  .finally(async () => {
    if (deployTarget() === "cloudflare") return;
    const { db } = await import("./db");
    db().$client.close();
  });
