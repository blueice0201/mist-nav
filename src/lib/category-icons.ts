export const categoryIcons = [
  { id: "folder", label: "文件夹" },
  { id: "globe", label: "网站" },
  { id: "star", label: "收藏" },
  { id: "bookmark", label: "书签" },
  { id: "briefcase", label: "工作" },
  { id: "code", label: "开发" },
  { id: "terminal", label: "终端" },
  { id: "palette", label: "设计" },
  { id: "image", label: "图片" },
  { id: "book-open", label: "阅读" },
  { id: "graduation-cap", label: "学习" },
  { id: "lightbulb", label: "灵感" },
  { id: "wrench", label: "工具" },
  { id: "server", label: "服务器" },
  { id: "database", label: "数据库" },
  { id: "cloud", label: "云服务" },
  { id: "shield", label: "安全" },
  { id: "music", label: "音乐" },
  { id: "video", label: "视频" },
  { id: "gamepad", label: "游戏" },
] as const;

export type CategoryIconId = (typeof categoryIcons)[number]["id"];
export const DEFAULT_CATEGORY_ICON: CategoryIconId = "folder";

export function isCategoryIconId(value: unknown): value is CategoryIconId {
  return typeof value === "string" && categoryIcons.some((item) => item.id === value);
}