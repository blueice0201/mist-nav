"use client";

import { useSyncExternalStore, type CSSProperties } from "react";
import { Check, Layers, Moon, MoveHorizontal, Sparkles, Sun } from "lucide-react";
import { appearanceKeys, isPalette, palettes, type Palette } from "@/lib/appearance";

type Appearance = { dark: boolean; palette: Palette; animated: boolean; workspaceGlass: boolean; wide: boolean };
const appearanceEvent = "mist:appearance";

function snapshot() {
  const { theme, palette, motion, workspaceGlass, wide } = document.documentElement.dataset;
  return `${theme === "dark" ? "dark" : "light"}:${isPalette(palette) ? palette : "blue"}:${motion === "off" ? "off" : "on"}:${workspaceGlass === "on" ? "on" : "off"}:${wide === "on" ? "on" : "off"}`;
}

function subscribe(onChange: () => void) {
  function syncStorage(event: StorageEvent) {
    if (event.key !== null && !Object.values(appearanceKeys).some((key) => key === event.key)) return;
    try {
      const root = document.documentElement;
      const palette = localStorage.getItem(appearanceKeys.palette);
      root.dataset.theme = localStorage.getItem(appearanceKeys.theme) === "dark" ? "dark" : "light";
      root.dataset.palette = isPalette(palette) ? palette : "blue";
      root.dataset.motion = localStorage.getItem(appearanceKeys.motion) === "off" ? "off" : "on";
      root.dataset.workspaceGlass = localStorage.getItem(appearanceKeys.workspaceGlass) === "on" ? "on" : "off";
      root.dataset.wide = localStorage.getItem(appearanceKeys.wide) === "on" ? "on" : "off";
    } catch { /* Keep this tab's appearance if browser storage is unavailable. */ }
    onChange();
  }
  window.addEventListener(appearanceEvent, onChange);
  window.addEventListener("storage", syncStorage);
  return () => {
    window.removeEventListener(appearanceEvent, onChange);
    window.removeEventListener("storage", syncStorage);
  };
}

function updateAppearance(values: Partial<Appearance>) {
  const root = document.documentElement;
  const updates = {
    ...(values.dark !== undefined && { theme: values.dark ? "dark" : "light" }),
    ...(values.palette !== undefined && { palette: values.palette }),
    ...(values.animated !== undefined && { motion: values.animated ? "on" : "off" }),
    ...(values.workspaceGlass !== undefined && { workspaceGlass: values.workspaceGlass ? "on" : "off" }),
    ...(values.wide !== undefined && { wide: values.wide ? "on" : "off" }),
  };
  for (const [key, value] of Object.entries(updates)) {
    root.dataset[key] = value;
    try { localStorage.setItem(appearanceKeys[key as keyof typeof appearanceKeys], value); }
    catch { /* Appearance still works for the current page without storage. */ }
  }
  window.dispatchEvent(new Event(appearanceEvent));
}

export function useAppearance() {
  const value = useSyncExternalStore(subscribe, snapshot, () => "light:blue:on:off:off");
  const [theme, palette, motion, glass, wide] = value.split(":");
  return { dark: theme === "dark", palette: palette as Palette, animated: motion === "on", workspaceGlass: glass === "on", wide: wide === "on", updateAppearance };
}

export function AppearanceSettings({ dark, palette, animated, workspaceGlass, wide, updateAppearance: update }: ReturnType<typeof useAppearance>) {
  return <div className="appearance-settings">
    <fieldset className="theme-picker">
      <legend>主题颜色</legend>
      <p>选一个喜欢的颜色，让空间有自己的气质。</p>
      <div className="theme-options">
        {palettes.map((option) => <button key={option.id} type="button" className="theme-option" data-palette={option.id} aria-label={`${option.name}主题`} aria-pressed={palette === option.id} style={{ "--swatch": option.color, "--swatch-wash": option.wash } as CSSProperties} onClick={() => update({ palette: option.id })}>
          <span className="theme-preview" aria-hidden="true"><span className="theme-preview-sidebar" /><span className="theme-preview-lines"><i /><i /><i /></span><span className="theme-selected">{palette === option.id && <Check size={13} strokeWidth={2.5} />}</span></span>
          <span className="theme-option-name"><i aria-hidden="true" />{option.name}</span>
        </button>)}
      </div>
    </fieldset>
    <div className="appearance-options settings-options">
      <button type="button" role="switch" aria-label="深色外观" aria-checked={dark} onClick={() => update({ dark: !dark })}><span>{dark ? <Moon size={18} /> : <Sun size={18} />}深色外观</span><span>{dark ? "已开启" : "已关闭"}<span className="appearance-switch" aria-hidden="true"><span>{dark ? <Moon size={12} /> : <Sun size={12} />}</span></span></span></button>
      <button type="button" role="switch" aria-label="主体毛玻璃" aria-describedby="workspace-glass-hint" aria-checked={workspaceGlass} onClick={() => update({ workspaceGlass: !workspaceGlass })}><span><Layers size={18} />主体毛玻璃</span><span>{workspaceGlass ? "已开启" : "已关闭"}<span className="appearance-switch" aria-hidden="true"><span /></span></span></button>
      <button type="button" role="switch" aria-label="背景动效" aria-describedby="motion-hint" aria-checked={animated} onClick={() => update({ animated: !animated })}><span><Sparkles size={18} />背景动效</span><span>{animated ? "已开启" : "已暂停"}<span className="appearance-switch" aria-hidden="true"><span /></span></span></button>
      <button type="button" role="switch" aria-label="超宽显示" aria-checked={wide} onClick={() => update({ wide: !wide })}><span><MoveHorizontal size={18} />超宽显示</span><span>{wide ? "已开启" : "已关闭"}<span className="appearance-switch" aria-hidden="true"><span /></span></span></button>
    </div>
    <p className="sr-only" id="workspace-glass-hint">同时切换首页主体的毛玻璃、边框和阴影。</p>
    <p className="appearance-hint" id="motion-hint">光晕随主题缓慢流动；开启系统“减少动态效果”时自动静止。</p>
    <p className="appearance-saved"><Check size={12} aria-hidden="true" />偏好自动保存在当前浏览器</p>
  </div>;
}
