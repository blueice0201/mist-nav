import { compareWeigh, descendantIds, flattenCategories } from "./categories";
import type { Category, Site, VaultData } from "./types";

export { MAX_PINNED_SITES } from "./site-limits";
export const SITE_ACCESS_PASSWORD_MAX_LENGTH = 256;
export type SiteFilter = "all" | "pinned" | "uncategorized" | "archived" | "certificates" | number;

export function siteCollections(data: VaultData, filter: SiteFilter, search: string, sort: string) {
  const query = search.trim().toLowerCase();
  const scope = typeof filter === "number" ? descendantIds(data.categories, filter) : null;
  const archived = filter === "archived";
  const inScope = (categoryId: number | null) => filter === "all" || (filter === "uncategorized" ? categoryId === null : categoryId !== null && !!scope?.has(categoryId));
  const matching = data.sites.filter((site) => {
    if ((site.archivedAt != null) !== archived) return false;
    const credential = data.credentials.find((item) => item.id === site.credentialId);
    return !query || [site.name, site.description, ...site.links, ...site.tags, credential?.title || "", credential?.username || "", site.loginUsername].some((text) => text.toLowerCase().includes(query));
  });
  return {
    pinned: archived ? [] : matching.filter((site) => site.pinned).sort(compareWeigh),
    mainSites: matching.filter((site) => archived || inScope(site.categoryId))
      .sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name, "zh-CN") : sort === "updated" ? b.updatedAt - a.updatedAt : sort === "clicks" ? b.clickCount - a.clickCount : archived ? (b.archivedAt ?? 0) - (a.archivedAt ?? 0) : 0) || compareWeigh(a, b)),
  };
}

export function groupSitesByCategory(categories: Category[], sortedSites: Site[], includeEmpty = false) {
  const entries = flattenCategories(categories);
  const categoryIds = new Set(entries.map(({ category }) => category.id));
  const parentIds = new Set(categories.map(({ parentId }) => parentId));
  const buckets = new Map<number | null, Site[]>();
  for (const site of sortedSites) {
    const id = site.categoryId !== null && categoryIds.has(site.categoryId) ? site.categoryId : null;
    const bucket = buckets.get(id) ?? [];
    bucket.push(site);
    buckets.set(id, bucket);
  }

  const groups: { category: Category | null; path: string; sites: Site[] }[] = [];
  for (const { category, path } of entries) {
    const sites = buckets.get(category.id);
    if (sites || (includeEmpty && !parentIds.has(category.id))) groups.push({ category, path, sites: sites ?? [] });
  }
  const uncategorized = buckets.get(null);
  if (uncategorized || includeEmpty) groups.push({ category: null, path: "未分类", sites: uncategorized ?? [] });
  return groups;
}
