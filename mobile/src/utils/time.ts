const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const monthYearFormatter = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
});

const shortMonthDayFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

export function toLocalIso(dateObj: Date = new Date()): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseLocalIso(iso: string): Date {
  return new Date(`${iso}T12:00:00`);
}

export function addDays(iso: string, delta: number): string {
  const d = parseLocalIso(iso);
  d.setDate(d.getDate() + delta);
  return toLocalIso(d);
}

export function mondayOfWeek(iso: string): string {
  const d = parseLocalIso(iso);
  const jsDay = d.getDay();
  const diff = jsDay === 0 ? -6 : 1 - jsDay;
  d.setDate(d.getDate() + diff);
  return toLocalIso(d);
}

export function weekdayMonZero(iso: string): number {
  const jsDay = parseLocalIso(iso).getDay();
  return jsDay === 0 ? 6 : jsDay - 1;
}

export function formatMonthYear(iso: string): string {
  return monthYearFormatter.format(parseLocalIso(iso));
}

export function formatShortMonthDay(iso: string): string {
  return shortMonthDayFormatter.format(parseLocalIso(iso));
}

export function formatShortDate(iso: string): string {
  return shortDateFormatter.format(parseLocalIso(iso));
}

export function formatClock(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function formatCompactClock(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? "p" : "a";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12}${suffix}` : `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

export function formatCountdown(dueIso: string | null, nowMs: number = Date.now()): string {
  if (!dueIso) return "No due date";
  const targetMs = Date.parse(dueIso);
  if (Number.isNaN(targetMs)) return "Unknown";

  const diffMs = targetMs - nowMs;
  const overdue = diffMs < 0;
  const absSeconds = Math.floor(Math.abs(diffMs) / 1000);
  const days = Math.floor(absSeconds / 86400);
  const hours = Math.floor((absSeconds % 86400) / 3600);
  const minutes = Math.floor((absSeconds % 3600) / 60);

  let body: string;
  if (days >= 1) {
    body = `${days}d ${hours}h`;
  } else if (hours >= 1) {
    body = `${hours}h ${minutes}m`;
  } else {
    body = `${Math.max(1, minutes)}m`;
  }
  return overdue ? `Overdue ${body}` : `${body} left`;
}

export function formatLocalDeadline(dueIso: string | null, hasDueTime: boolean): string {
  if (!dueIso) return "No due date";
  const d = new Date(dueIso);
  if (Number.isNaN(d.getTime())) return "Invalid date";
  const datePart = shortDateFormatter.format(d);
  if (!hasDueTime) return `${datePart} (all day)`;
  return `${datePart} · ${timeFormatter.format(d)}`;
}

export function formatRelativeTime(iso: string | null, nowMs: number = Date.now()): string {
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
  return shortMonthDayFormatter.format(new Date(ts));
}

export function assignmentDueDateIso(dueIso: string | null): string | null {
  if (!dueIso) return null;
  const parsed = new Date(dueIso);
  if (Number.isNaN(parsed.getTime())) return null;
  return toLocalIso(parsed);
}

export function abbreviateCourse(name: string, maxLen = 12): string {
  const clean = name.trim();
  if (clean.length <= maxLen) return clean;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const acronym = words
      .filter((w) => !["and", "of", "the", "in", "for", "&"].includes(w.toLowerCase()))
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("");
    if (acronym.length >= 2 && acronym.length <= 5) {
      return acronym;
    }
  }
  return `${clean.slice(0, maxLen - 1)}…`;
}
