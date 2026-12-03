export const palettes = [
  { id: "blue", name: "雾蓝", color: "#557dbb", wash: "#dce9fa" },
  { id: "jade", name: "松绿", color: "#37836b", wash: "#d9eee5" },
  { id: "violet", name: "鸢紫", color: "#8860b5", wash: "#eadef5" },
  { id: "rose", name: "玫瑰", color: "#b45d7b", wash: "#f5dee7" },
  { id: "amber", name: "琥珀", color: "#a66d29", wash: "#f5e7cc" },
  { id: "glacier", name: "冰川", color: "#24788a", wash: "#d9f0f3" },
  { id: "coral", name: "珊瑚", color: "#b65c45", wash: "#f6e1d9" },
  { id: "lime", name: "青柠", color: "#617a2e", wash: "#e8efd6" },
  { id: "slate", name: "岩灰", color: "#687381", wash: "#e4e8ed" },
  { id: "rainbow", name: "彩虹", color: "#8657a5", wash: "#eadef5" },
] as const;

export type Palette = typeof palettes[number]["id"];
export const appearanceKeys = { theme: "mist-theme", palette: "mist-palette", motion: "mist-motion", workspaceGlass: "mist-workspace-glass", wide: "mist-wide" } as const;

export function isPalette(value: unknown): value is Palette {
  return palettes.some((palette) => palette.id === value);
}

// Only static, validated values are written before paint; no user content is embedded.
export const appearanceScript = `(()=>{try{const r=document.documentElement,s=localStorage,k=${JSON.stringify(appearanceKeys)},p=s.getItem(k.palette);r.dataset.theme=s.getItem(k.theme)==="dark"?"dark":"light";r.dataset.palette=${JSON.stringify(palettes.map(({ id }) => id))}.includes(p)?p:"blue";r.dataset.motion=s.getItem(k.motion)==="off"?"off":"on";r.dataset.workspaceGlass=s.getItem(k.workspaceGlass)==="on"?"on":"off";r.dataset.wide=s.getItem(k.wide)==="on"?"on":"off"}catch{}})()`;
