export type ThemeMode = "system" | "light" | "dark";
export type AccentColor = "blue" | "orange" | "indigo" | "teal" | "green" | "pink";

const THEME_STORAGE_KEY = "spoolsplit_theme_mode";
const ACCENT_STORAGE_KEY = "spoolsplit_accent";

export const ACCENT_OPTIONS: Array<{
  id: AccentColor;
  label: string;
  lightHex: string;
  darkHex: string;
}> = [
  { id: "blue", label: "Blu Apple", lightHex: "#007AFF", darkHex: "#0A84FF" },
  { id: "orange", label: "Arancio", lightHex: "#D94E0F", darkHex: "#FF6929" },
  { id: "indigo", label: "Indaco", lightHex: "#5856D6", darkHex: "#5E5CE6" },
  { id: "teal", label: "Verde acqua", lightHex: "#0C7B93", darkHex: "#40C8E0" },
  { id: "green", label: "Verde", lightHex: "#248A3D", darkHex: "#30D158" },
  { id: "pink", label: "Rosa", lightHex: "#C91E4E", darkHex: "#FF375F" },
];

export function getSavedThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // ignore storage errors
  }
  return "system";
}

export function getSavedAccent(): AccentColor {
  try {
    const raw = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (
      raw === "blue" ||
      raw === "orange" ||
      raw === "indigo" ||
      raw === "teal" ||
      raw === "green" ||
      raw === "pink"
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return "blue";
}

export function resolveEffectiveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function applyTheme(mode: ThemeMode, accent: AccentColor) {
  const effective = resolveEffectiveTheme(mode);
  const root = document.documentElement;
  root.dataset.theme = effective;
  root.dataset.accent = accent;
  root.classList.toggle("dark", effective === "dark");

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute("content", effective === "dark" ? "#161618" : "#F5F5F7");
  }
}

export function saveAndApplyTheme(mode: ThemeMode, accent: AccentColor) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
    localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  } catch {
    // ignore storage errors
  }
  applyTheme(mode, accent);
}

export function initTheme(): () => void {
  const mode = getSavedThemeMode();
  const accent = getSavedAccent();
  applyTheme(mode, accent);

  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (getSavedThemeMode() === "system") {
      applyTheme("system", getSavedAccent());
    }
  };
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
