import { test } from "node:test";
import assert from "node:assert/strict";
import { groupSitesByCategory, siteCollections, type SiteFilter } from "../src/lib/sites";
import type { Site, VaultData } from "../src/lib/types";

function site(id: number, categoryId: number | null, weigh: number, values: Partial<Site> = {}): Site {
  return {
    id, categoryId, weigh, name: `Site ${id}`, description: "", links: [], tags: [], pinned: false,
    credentialId: null, isPublic: false, monitor: false, archivedAt: null, createdAt: 0, updatedAt: 0,
    clickCount: 0, lastClickedAt: null, hasTotp: false, hasAccessPassword: false, status: 0, checkedAt: null, checkError: "",
    ...values, loginUsername: values.loginUsername ?? "", hasLoginPassword: values.hasLoginPassword ?? false,
  };
}

const data: VaultData = {
  categories: [
    { id: 1, parentId: null, name: "Personal", icon: "folder", weigh: 10 },
    { id: 2, parentId: 4, name: "Docs", icon: "folder", weigh: 30 },
    { id: 3, parentId: 4, name: "Projects", icon: "folder", weigh: 40 },
    { id: 4, parentId: null, name: "Work", icon: "folder", weigh: 20 },
    { id: 5, parentId: 4, name: "Empty", icon: "folder", weigh: 50 },
  ],
  sites: [
    site(1, 1, 100), site(2, 2, 200, { pinned: true, tags: ["DevTools"] }), site(3, 3, 300),
    site(4, 4, 10, { name: "Alpha Work", pinned: true }), site(5, 4, 20, { name: "Zulu Work" }),
    site(6, null, 1000), site(7, 2, 1000, { archivedAt: 1 }), site(8, 3, 300),
  ],
  credentials: [], certificates: [],
};

function collections(filter: SiteFilter = "all", search = "", sort = "default") {
  const { pinned, mainSites } = siteCollections(data, filter, search, sort);
  return {
    pinned: pinned.map(({ id }) => id),
    groups: groupSitesByCategory(data.categories, mainSites).map(({ path, sites }) => [path, sites.map(({ id }) => id)]),
  };
}

test("category groups follow the sidebar tree order, then each group follows site order", () => {
  assert.deepEqual(collections(), {
    pinned: [2, 4],
    groups: [["Work", [5, 4]], ["Work / Projects", [3, 8]], ["Work / Docs", [2]], ["Personal", [1]], ["未分类", [6]]],
  });
  assert.deepEqual(collections("all", "", "name"), {
    pinned: [2, 4],
    groups: [["Work", [4, 5]], ["Work / Projects", [3, 8]], ["Work / Docs", [2]], ["Personal", [1]], ["未分类", [6]]],
  });
});

test("category and search filters preserve pin placement without leaking sites into unrelated groups", () => {
  assert.deepEqual(collections(4), {
    pinned: [2, 4], groups: [["Work", [5, 4]], ["Work / Projects", [3, 8]], ["Work / Docs", [2]]],
  });
  assert.deepEqual(collections(2), { pinned: [2, 4], groups: [["Work / Docs", [2]]] });
  assert.deepEqual(collections("all", " alpha "), { pinned: [4], groups: [["Work", [4]]] });
  assert.deepEqual(collections("uncategorized"), { pinned: [2, 4], groups: [["未分类", [6]]] });
  assert.deepEqual(collections("all", " devtools "), { pinned: [2], groups: [["Work / Docs", [2]]] });
  assert.deepEqual(collections("pinned"), { pinned: [2, 4], groups: [] });
});

test("continuous browsing skips empty parent groups but keeps empty leaf destinations", () => {
  const categories = [...data.categories, { id: 6, parentId: 3, name: "Client", icon: "folder" as const, weigh: 10 }];
  const groups = groupSitesByCategory(categories, [site(9, 6, 1)], true);
  assert.deepEqual(groups.map(({ path, sites }) => [path, sites.map(({ id }) => id)]), [
    ["Work / Empty", []], ["Work / Projects / Client", [9]], ["Work / Docs", []], ["Personal", []], ["未分类", []],
  ]);
});

test("continuous browsing keeps parents with their own sites separate from their children", () => {
  const { mainSites } = siteCollections(data, "all", "", "default");
  const groups = groupSitesByCategory(data.categories, mainSites, true);
  assert.deepEqual(groups.map(({ path, sites }) => [path, sites.map(({ id }) => id)]), [
    ["Work", [5, 4]], ["Work / Empty", []], ["Work / Projects", [3, 8]], ["Work / Docs", [2]], ["Personal", [1]], ["未分类", [6]],
  ]);
});
