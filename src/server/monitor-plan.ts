import type { DeployTarget } from "./runtime";

export const cloudflareCertificateChecksDisabled = "Cloudflare 部署已禁用证书检测";

export const monitorTaskNames = ["certificates", "sites", "note-links"] as const;
export type MonitorTask = (typeof monitorTaskNames)[number];

export function monitorTasksFor(target: DeployTarget): MonitorTask[] {
  return target === "cloudflare" ? ["certificates", "sites", "note-links"] : ["certificates", "sites", "note-links"];
}

export type MonitorTaskResult = { task: MonitorTask; ok: boolean; error?: string; [key: string]: unknown };

export async function runMonitorTasks(target: DeployTarget, run: (task: MonitorTask) => Promise<Record<string, unknown>>) {
  const results: MonitorTaskResult[] = [];
  for (const task of monitorTasksFor(target)) {
    try {
      results.push({ ...(await run(task)), task, module: task, ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "检测任务失败";
      console.error(`检测任务 ${task} 失败：${message}`);
      results.push({ task, ok: false, error: message });
    }
  }
  return results;
}
