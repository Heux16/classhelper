export function formatCountdown(dueIso: string | null, nowMs: number): string {
  if (!dueIso) return "No due date";
  const targetMs = Date.parse(dueIso);
  if (Number.isNaN(targetMs)) return "Unknown deadline";

  const diffMs = targetMs - nowMs;
  const overdue = diffMs < 0;
  const absSeconds = Math.floor(Math.abs(diffMs) / 1000);

  const days = Math.floor(absSeconds / 86400);
  const hours = Math.floor((absSeconds % 86400) / 3600);
  const minutes = Math.floor((absSeconds % 3600) / 60);
  const seconds = absSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, "0");

  let body: string;
  if (days >= 1) {
    body = `${days}d ${hours}h`;
  } else if (hours >= 1) {
    body = `${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
  } else {
    body = `${pad(minutes)}m ${pad(seconds)}s`;
  }

  return overdue ? `Overdue by ${body}` : `${body} left`;
}

export function formatLocalDeadline(dueIso: string | null, hasDueTime: boolean): string {
  if (!dueIso) return "No due date";
  const date = new Date(dueIso);
  if (Number.isNaN(date.getTime())) return "Invalid date";

  const datePart = date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  if (!hasDueTime) {
    return `${datePart} (end of day)`;
  }
  const timePart = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${datePart} at ${timePart}`;
}

export function formatRelativeTime(iso: string | null, nowMs: number): string {
  if (!iso) return "Never";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.floor((nowMs - ts) / 1000);

  if (diffSec < 15) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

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
