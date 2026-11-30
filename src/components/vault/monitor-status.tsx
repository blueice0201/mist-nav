"use client";

import { cn } from "@/lib/utils";
import type { CertificateStatus } from "@/lib/types";
import { Tooltip } from "@/components/ui/tooltip";

export function MonitorStatus({ status, checkedAt, expiresAt, checkError = "", archivedAt = null, monitor, compact = false, pendingLabel, pendingDetail }: { status: CertificateStatus; checkedAt: number | null; expiresAt?: number | null; checkError?: string; archivedAt?: number | null; monitor?: boolean; compact?: boolean; pendingLabel?: string; pendingDetail?: string }) {
  if (archivedAt !== null) return compact ? null : <span className="monitor-status monitor-pending">已归档</span>;
  if (monitor === false) return compact ? null : <span className="monitor-status monitor-pending">未开启</span>;
  const states = { 0: { label: "异常", className: "monitor-abnormal" }, 1: { label: "正常", className: "monitor-normal" }, 2: { label: "即将过期", className: "monitor-expiring" } };
  const state = checkedAt === null ? { label: pendingLabel ?? "待检测", className: "monitor-pending" } : states[status];
  const site = expiresAt === undefined;
  const siteAbnormal = site && checkedAt !== null && status === 0;
  const showDot = !site || siteAbnormal;
  const expiring = checkedAt !== null && status === 2;
  const date = (value: number) => new Date(value).toLocaleString("zh-CN", { hour12: false });
  const timing = checkedAt === null ? (pendingDetail ?? "等待服务器定时任务检测") : expiresAt === undefined ? `最近检测：${date(checkedAt)}` : `到期时间：${expiresAt === null ? "暂未获取" : date(expiresAt)}`;
  const details = [state.label, timing, checkError].filter(Boolean).join(" · ");
  if (compact && !showDot) return null;
  return <Tooltip content={details}><span className={cn("monitor-status", (compact || expiring) && "monitor-status-compact", (expiring || siteAbnormal) && "monitor-ripple", state.className)} aria-label={state.label} tabIndex={0}>{showDot && <i aria-hidden="true" />}{!compact && !expiring && state.label}</span></Tooltip>;
}
