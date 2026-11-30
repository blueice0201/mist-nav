export const PRIVATE_ATTACHMENT_COUNT = 10;
export const PRIVATE_ATTACHMENT_FILE_SIZE = 50 * 1024 * 1024;
export const CLOUDFLARE_ATTACHMENT_FILE_SIZE = 20 * 1024 * 1024;
export const PRIVATE_ATTACHMENT_TOTAL_SIZE = 100 * 1024 * 1024;

const isCloudflareBuild = typeof process !== "undefined" && process.env.MIST_DEPLOY_TARGET === "cloudflare";
export const MAX_ATTACHMENT_FILE_SIZE = isCloudflareBuild ? CLOUDFLARE_ATTACHMENT_FILE_SIZE : PRIVATE_ATTACHMENT_FILE_SIZE;

export function privateAttachmentError(files: { name: string; size: number }[], maxCount = PRIVATE_ATTACHMENT_COUNT): string | null {
  if (files.length > maxCount) return `最多添加 ${maxCount} 个附件`;
  const large = files.find((file) => file.size > MAX_ATTACHMENT_FILE_SIZE);
  if (large) return `“${large.name}”超过单个附件 ${MAX_ATTACHMENT_FILE_SIZE / (1024 * 1024)}MB 的限制`;
  if (files.reduce((total, file) => total + file.size, 0) > PRIVATE_ATTACHMENT_TOTAL_SIZE) return "附件总大小不能超过 100MB";
  return null;
}
