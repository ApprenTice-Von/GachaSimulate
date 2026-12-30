import type { DisplayTheme } from "../shared/tauri_desktop_contract";

export type WorkbenchTheme = "light" | "dark" | "system";

const theme_storage_key = "gachasimulate.workbench-theme";

const dark_scheme = "(prefers-color-scheme: dark)";

export function resolve_workbench_theme(theme: WorkbenchTheme): DisplayTheme {
  if (theme === "dark" || theme === "light") {
    return theme;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(dark_scheme).matches
  ) {
    return "dark";
  }
  return "light";
}

function apply_theme(theme: WorkbenchTheme): DisplayTheme {
  const resolved = resolve_workbench_theme(theme);
  if (typeof document !== "undefined" && document.body?.dataset) {
    document.body.dataset.workbenchTheme = resolved;
  }
  return resolved;
}

export function watch_theme(
  theme: WorkbenchTheme,
  on_resolve?: (resolved: DisplayTheme) => void,
) {
  const apply = () => {
    const resolved = apply_theme(theme);
    on_resolve?.(resolved);
  };
  apply();
  if (
    theme === "system" &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    const system_dark = window.matchMedia(dark_scheme);
    system_dark.addEventListener?.("change", apply);
    return () => system_dark.removeEventListener?.("change", apply);
  }
}

export function restore_theme(): WorkbenchTheme {
  let theme: WorkbenchTheme = "light";
  try {
    const stored = localStorage.getItem(theme_storage_key);
    if (stored === "dark" || stored === "system") theme = stored;
  } catch {
    // Storage may be unavailable; the default theme remains usable.
  }
  apply_theme(theme);
  return theme;
}

export function save_theme(theme: WorkbenchTheme): boolean {
  try {
    localStorage.setItem(theme_storage_key, theme);
    return true;
  } catch {
    return false;
  }
}
