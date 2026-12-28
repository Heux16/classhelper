import AsyncStorage from "@react-native-async-storage/async-storage";
import type {
  AcademicHoliday,
  Announcement,
  AppNotification,
  Assignment,
  AttendanceStatus,
  AttendanceSummaryResponse,
  AuthUser,
  Course,
  CourseMaterial,
  DayScheduleResponse,
  TimetableSlot,
  UserPreferences,
  WidgetSummaryResponse,
} from "../api/types";

const SNAPSHOT_KEY = "classhelper_offline_snapshot_v1";
const WIDGET_CACHE_KEY = "classhelper_widget_summary_v1";
const ATTENDANCE_QUEUE_KEY = "classhelper_offline_attendance_queue_v1";

export interface OfflineSnapshot {
  user: AuthUser | null;
  courses: Course[];
  assignments: Assignment[];
  announcements: Announcement[];
  materials: CourseMaterial[];
  notifications: AppNotification[];
  unreadCount: number;
  preferences: UserPreferences | null;
  timetableSlots: TimetableSlot[];
  holidays: AcademicHoliday[];
  todaySchedule: DayScheduleResponse | null;
  attendanceSummary: AttendanceSummaryResponse | null;
  widgetSummary: WidgetSummaryResponse | null;
  lastUpdatedAt: string | null;
}

export interface QueuedAttendanceAction {
  session_key: string;
  class_date: string;
  timetable_slot_id: number | null;
  extra_class_id: number | null;
  status: AttendanceStatus | null;
  queued_at: string;
}

export const EMPTY_SNAPSHOT: OfflineSnapshot = {
  user: null,
  courses: [],
  assignments: [],
  announcements: [],
  materials: [],
  notifications: [],
  unreadCount: 0,
  preferences: null,
  timetableSlots: [],
  holidays: [],
  todaySchedule: null,
  attendanceSummary: null,
  widgetSummary: null,
  lastUpdatedAt: null,
};

export async function loadOfflineSnapshot(): Promise<OfflineSnapshot> {
  try {
    const raw = await AsyncStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return EMPTY_SNAPSHOT;
    const parsed = JSON.parse(raw) as Partial<OfflineSnapshot>;
    return { ...EMPTY_SNAPSHOT, ...parsed };
  } catch {
    return EMPTY_SNAPSHOT;
  }
}

export async function saveOfflineSnapshot(snapshot: OfflineSnapshot): Promise<void> {
  try {
    await AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
    if (snapshot.widgetSummary) {
      await AsyncStorage.setItem(WIDGET_CACHE_KEY, JSON.stringify(snapshot.widgetSummary));
    }
  } catch {
    // ignore storage quota errors
  }
}

export async function clearOfflineData(): Promise<void> {
  try {
    await AsyncStorage.multiRemove([SNAPSHOT_KEY, WIDGET_CACHE_KEY, ATTENDANCE_QUEUE_KEY]);
  } catch {
    // ignore
  }
}

export async function loadCachedWidgetSummary(): Promise<WidgetSummaryResponse | null> {
  try {
    const raw = await AsyncStorage.getItem(WIDGET_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as WidgetSummaryResponse;
  } catch {
    return null;
  }
}

export async function saveCachedWidgetSummary(summary: WidgetSummaryResponse): Promise<void> {
  try {
    await AsyncStorage.setItem(WIDGET_CACHE_KEY, JSON.stringify(summary));
  } catch {
    // ignore
  }
}

export async function loadAttendanceQueue(): Promise<QueuedAttendanceAction[]> {
  try {
    const raw = await AsyncStorage.getItem(ATTENDANCE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedAttendanceAction[]) : [];
  } catch {
    return [];
  }
}

export async function enqueueAttendanceAction(
  action: Omit<QueuedAttendanceAction, "queued_at">
): Promise<QueuedAttendanceAction[]> {
  const existing = await loadAttendanceQueue();
  const filtered = existing.filter((item) => item.session_key !== action.session_key);
  const next: QueuedAttendanceAction[] = [
    ...filtered,
    { ...action, queued_at: new Date().toISOString() },
  ];
  await AsyncStorage.setItem(ATTENDANCE_QUEUE_KEY, JSON.stringify(next));
  return next;
}

export async function saveAttendanceQueue(items: QueuedAttendanceAction[]): Promise<void> {
  if (items.length === 0) {
    await AsyncStorage.removeItem(ATTENDANCE_QUEUE_KEY);
  } else {
    await AsyncStorage.setItem(ATTENDANCE_QUEUE_KEY, JSON.stringify(items));
  }
}

export function applyAttendanceToWidgetSummary(
  summary: WidgetSummaryResponse | null,
  sessionKey: string,
  status: AttendanceStatus | null
): WidgetSummaryResponse | null {
  if (!summary) return null;
  const patchList = <T extends { session_key: string; attendance_status: AttendanceStatus | null }>(
    list: T[]
  ): T[] =>
    list.map((s) =>
      s.session_key === sessionKey ? { ...s, attendance_status: status } : s
    );

  return {
    ...summary,
    today: summary.today
      ? { ...summary.today, sessions: patchList(summary.today.sessions) }
      : null,
    week: {
      ...summary.week,
      days: summary.week.days.map((d) => ({
        ...d,
        classes: patchList(d.classes),
      })),
    },
  };
}
