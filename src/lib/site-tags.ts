import { z } from "zod";

export const MAX_SITE_TAGS = 5;
export const MAX_SITE_TAG_LENGTH = 20;
export const siteTagInput = z.string().trim().min(1, "请输入标签名称")
  .max(MAX_SITE_TAG_LENGTH, `每个标签最多 ${MAX_SITE_TAG_LENGTH} 字`);
export const siteTagsInput = z.array(siteTagInput).max(MAX_SITE_TAGS, `每个站点最多 ${MAX_SITE_TAGS} 个标签`).transform((tags) => {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});

export function visibleSiteTagCount(widths: readonly number[], available: number, gap: number, counterWidth: number) {
  let used = 0;
  let visible = 0;
  for (const [index, width] of widths.entries()) {
    used += width + (index === 0 ? 0 : gap);
    const overflow = index < widths.length - 1 ? gap + counterWidth : 0;
    if (used + overflow <= available) visible = index + 1;
  }
  return visible;
}
