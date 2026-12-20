export type ThemeId = "christmas" | "cfp-stadium" | "new-years" | "trenches";
export type ThemePreference = "auto" | ThemeId;

export interface GameTheme {
  id: ThemeId;
  name: string;
  pill: string;
  skyTop: string;
  skyBottom: string;
  accent: string;
  accentAlt: string;
  trail: string;
  trailCore: string;
  crashHeadline: string;
  crashSubhead: string;
  vehicle: "sleigh" | "football" | "gold-rocket" | "cyber-rocket";
  chute: "gift" | "football" | "champagne" | "mint";
  atmosphere: "snow" | "stadium" | "fireworks" | "grid";
}

export const THEME_STORAGE_KEY = "rug-rocket-theme";

export const THEMES: Record<ThemeId, GameTheme> = {
  christmas: {
    id: "christmas",
    name: "Midnight Christmas",
    pill: "Christmas",
    skyTop: "#050814",
    skyBottom: "#0b1630",
    accent: "#ff4d6d",
    accentAlt: "#f6d37a",
    trail: "#ff6b8a",
    trailCore: "#fff4d2",
    crashHeadline: "COAL RUG!",
    crashSubhead: "FROST SHOCKWAVE",
    vehicle: "sleigh",
    chute: "gift",
    atmosphere: "snow",
  },
  "cfp-stadium": {
    id: "cfp-stadium",
    name: "Playoff Stadium Night",
    pill: "Playoff Night",
    skyTop: "#04070d",
    skyBottom: "#102033",
    accent: "#3ee0ff",
    accentAlt: "#ffb020",
    trail: "#3ee0ff",
    trailCore: "#fff6d8",
    crashHeadline: "SACKED!",
    crashSubhead: "FUMBLE!",
    vehicle: "football",
    chute: "football",
    atmosphere: "stadium",
  },
  "new-years": {
    id: "new-years",
    name: "New Year's Gold",
    pill: "New Year's",
    skyTop: "#050505",
    skyBottom: "#16120a",
    accent: "#f5c451",
    accentAlt: "#fff4cc",
    trail: "#f5c451",
    trailCore: "#fffdf4",
    crashHeadline: "MIDNIGHT BUST!",
    crashSubhead: "GOLD SHOCKWAVE",
    vehicle: "gold-rocket",
    chute: "champagne",
    atmosphere: "fireworks",
  },
  trenches: {
    id: "trenches",
    name: "Solana Trenches",
    pill: "Trenches",
    skyTop: "#05070c",
    skyBottom: "#101624",
    accent: "#14f195",
    accentAlt: "#9945ff",
    trail: "#14f195",
    trailCore: "#f4fffb",
    crashHeadline: "DEV DUMPED!",
    crashSubhead: "RED CANDLE NUKE",
    vehicle: "cyber-rocket",
    chute: "mint",
    atmosphere: "grid",
  },
};

export const THEME_OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: "auto", label: "Auto (Live)" },
  { id: "christmas", label: "Christmas" },
  { id: "cfp-stadium", label: "Playoff Night" },
  { id: "new-years", label: "New Year's" },
  { id: "trenches", label: "Trenches" },
];

export function isThemePreference(value: string | null): value is ThemePreference {
  return value === "auto" || value === "christmas" || value === "cfp-stadium" || value === "new-years" || value === "trenches";
}

export function newYorkMonthDay(date = new Date()): { month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  return {
    month: Number(parts.find((part) => part.type === "month")?.value ?? 1),
    day: Number(parts.find((part) => part.type === "day")?.value ?? 1),
  };
}

export function scheduledThemeId(date = new Date()): ThemeId {
  const { month, day } = newYorkMonthDay(date);
  if (month === 12 && day >= 20 && day <= 25) return "christmas";
  if (month === 12 && day >= 26 && day <= 30) return "cfp-stadium";
  if ((month === 12 && day === 31) || (month === 1 && day === 1)) return "new-years";
  return "trenches";
}

export function resolveTheme(preference: ThemePreference, date = new Date()): GameTheme {
  const id = preference === "auto" ? scheduledThemeId(date) : preference;
  return THEMES[id];
}
