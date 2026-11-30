export const STORAGE_MB_BYTES = 1024 * 1024;
export const DEFAULT_STORAGE_QUOTA_MB = 200;
export const MAX_STORAGE_QUOTA_MB = 1024 * 1024;

export function formatStorageUsage(bytes: number) {
  const mb = bytes / STORAGE_MB_BYTES;
  if (mb > 0 && mb < 0.01) return "< 0.01 MB";
  return `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(mb)} MB`;
}
