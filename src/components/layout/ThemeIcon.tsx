"use client";

import { useSyncExternalStore } from "react";

import { resolveTheme } from "@/config/theme";
import { getServerThemeModeSnapshot, getThemeModeSnapshot, subscribeThemeMode } from "@/lib/theme";

/**
 * 与显示模式共用同一快照，由 React 更新图标，避免 hydration 重复插入。
 *
 * 图标改由主题注册表列出 PNG 候选（`sizes` 交给浏览器选择，通常只取一个），
 * 不再引用 114 KB 的 SVG —— 只有网页标签页需要它，首访没必要为 favicon 付一次全量下载。
 */
export function ThemeIcon() {
  const mode = useSyncExternalStore(
    subscribeThemeMode,
    getThemeModeSnapshot,
    getServerThemeModeSnapshot,
  );

  return (
    <>
      {resolveTheme(mode).icon.map((icon) => (
        <link key={icon.href} rel="icon" href={icon.href} type="image/png" sizes={icon.sizes} />
      ))}
    </>
  );
}
