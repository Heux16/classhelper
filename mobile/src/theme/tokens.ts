export const Colors = {
  bgCanvas: "#F7F8F5",
  bgSheet: "#FFFFFF",
  bgRail: "#EEF1EC",
  inkPrimary: "#14211D",
  inkSecondary: "#52625D",
  inkMuted: "#74847F",
  accent: "#0F6B54",
  accentHover: "#0B5240",
  accentTint: "#E6F2EE",
  danger: "#B91C1C",
  dangerTint: "#FEF2F2",
  warn: "#B45309",
  warnTint: "#FFFBEB",
  hairline: "#D9E0DB",
  white: "#FFFFFF",
} as const;

export const COURSE_SWATCHES = [
  "#0F6B54", // Chalkboard Emerald
  "#255B84", // Cobalt Slate
  "#9A6317", // Ochre Gold
  "#6E3E7B", // Plum Ink
  "#3C6E47", // Pine Moss
  "#9C4134", // Terracotta Ink
] as const;

export function getCourseColor(colorIndex: number | null | undefined): string {
  const idx = Math.abs(colorIndex ?? 0) % COURSE_SWATCHES.length;
  return COURSE_SWATCHES[idx];
}

export const Radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
} as const;
