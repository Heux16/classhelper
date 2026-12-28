import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import type {
  AcademicHoliday,
  Announcement,
  AppNotification,
  Assignment,
  AttendanceStatus,
  AttendanceSummaryResponse,
  AuthUser,
  ClassType,
  Course,
  CourseAttendanceSummary,
  CourseMaterial,
  DayScheduleResponse,
  ManualWorkType,
  ScheduleRangeResponse,
  ScheduleSession,
  SyncStats,
  TimetableSlot,
  UserPreferences,
  WidgetSummaryResponse,
} from "./types";

const SESSION_TOKEN_KEY = "classhelper_session_token_v1";
const API_BASE_OVERRIDE_KEY = "classhelper_api_base_override_v1";

const DEFAULT_API_BASE = (
  (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined) ||
  process.env.EXPO_PUBLIC_API_BASE_URL ||
  "https://frontend-seven-psi-67.vercel.app"
).replace(/\/+$/, "");

let cachedToken: string | null | undefined = undefined;
let cachedBaseUrl: string | null = null;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function getApiBaseUrl(): Promise<string> {
  if (cachedBaseUrl) return cachedBaseUrl;
  try {
    const override = await AsyncStorage.getItem(API_BASE_OVERRIDE_KEY);
    if (override && override.trim()) {
      cachedBaseUrl = override.trim().replace(/\/+$/, "");
      return cachedBaseUrl;
    }
  } catch {
    // ignore storage read error
  }
  return DEFAULT_API_BASE;
}

export async function setApiBaseUrlOverride(url: string | null): Promise<string> {
  const cleaned = url ? url.trim().replace(/\/+$/, "") : "";
  if (cleaned) {
    await AsyncStorage.setItem(API_BASE_OVERRIDE_KEY, cleaned);
    cachedBaseUrl = cleaned;
    return cleaned;
  }
  await AsyncStorage.removeItem(API_BASE_OVERRIDE_KEY);
  cachedBaseUrl = null;
  return DEFAULT_API_BASE;
}

export async function getStoredSessionToken(): Promise<string | null> {
  if (cachedToken !== undefined) return cachedToken;
  try {
    const token = await SecureStore.getItemAsync(SESSION_TOKEN_KEY);
    cachedToken = token || null;
    return cachedToken;
  } catch {
    return null;
  }
}

export async function setStoredSessionToken(token: string | null): Promise<void> {
  cachedToken = token;
  try {
    if (token) {
      await SecureStore.setItemAsync(SESSION_TOKEN_KEY, token);
    } else {
      await SecureStore.deleteItemAsync(SESSION_TOKEN_KEY);
    }
  } catch {
    // ignore secure store failure
  }
}

export async function getMobileGoogleLoginUrl(redirectUri: string): Promise<string> {
  const base = await getApiBaseUrl();
  const qs = new URLSearchParams({
    client: "mobile",
    redirect_uri: redirectUri,
  });
  return `${base}/api/v1/auth/google/login?${qs.toString()}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const [base, token] = await Promise.all([getApiBaseUrl(), getStoredSessionToken()]);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init?.headers ? (init.headers as Record<string, string>) : {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${base}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") {
        detail = data.detail;
      }
    } catch {
      // ignore non-JSON error
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export const api = {
  getMe: () => request<AuthUser>("/api/v1/auth/me"),
  logout: () => request<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }),
  triggerSync: () => request<SyncStats>("/api/v1/sync", { method: "POST" }),
  triggerGmailSync: () =>
    request<{
      skipped: boolean;
      gmail_subjects: number;
      new_assignments: number;
      new_announcements: number;
      new_materials: number;
      reminders_sent: number;
    }>("/api/v1/gmail/sync", { method: "POST" }),

  listCourses: (semester = "current") => {
    const qs = new URLSearchParams({ semester });
    return request<{ items: Course[] }>(`/api/v1/courses?${qs.toString()}`);
  },
  listAssignments: (params?: {
    courseId?: number | null;
    semester?: string;
    status?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.courseId) qs.set("course_id", String(params.courseId));
    if (params?.semester) qs.set("semester", params.semester);
    if (params?.status && params.status !== "all") qs.set("status", params.status);
    if (params?.search?.trim()) qs.set("search", params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: Assignment[] }>(`/api/v1/assignments${suffix}`);
  },
  createManualAssignment: (payload: {
    title: string;
    course_id?: number | null;
    work_type: ManualWorkType;
    due_at?: string | null;
    has_due_time?: boolean;
    description?: string | null;
  }) =>
    request<Assignment>("/api/v1/assignments", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateAssignment: (
    assignmentId: number,
    patch: {
      is_done?: boolean;
      due_at?: string | null;
      has_due_time?: boolean;
      title?: string;
    }
  ) =>
    request<Assignment>(`/api/v1/assignments/${assignmentId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteManualAssignment: (assignmentId: number) =>
    request<{ deleted: boolean; id: number }>(`/api/v1/assignments/${assignmentId}`, {
      method: "DELETE",
    }),

  listAnnouncements: (semester = "current") =>
    request<{ items: Announcement[] }>(
      `/api/v1/announcements?semester=${encodeURIComponent(semester)}`
    ),
  listMaterials: (semester = "current") =>
    request<{ items: CourseMaterial[] }>(
      `/api/v1/materials?semester=${encodeURIComponent(semester)}`
    ),
  listNotifications: (semester = "current", limit = 60) =>
    request<{ items: AppNotification[]; unread_count: number }>(
      `/api/v1/notifications?semester=${encodeURIComponent(semester)}&limit=${limit}`
    ),
  markNotificationRead: (id: number, semester = "current") =>
    request<{ item: AppNotification; unread_count: number }>(
      `/api/v1/notifications/${id}/read?semester=${encodeURIComponent(semester)}`,
      { method: "POST" }
    ),
  markAllNotificationsRead: (semester = "current") =>
    request<{ updated: number; unread_count: number }>(
      `/api/v1/notifications/read-all?semester=${encodeURIComponent(semester)}`,
      { method: "POST" }
    ),

  getPreferences: () => request<UserPreferences>("/api/v1/preferences"),
  updatePreferences: (patch: Partial<UserPreferences>) =>
    request<UserPreferences>("/api/v1/preferences", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  getDaySchedule: (dateStr: string, semester = "current") =>
    request<DayScheduleResponse>(
      `/api/v1/schedule/day?date=${encodeURIComponent(dateStr)}&semester=${encodeURIComponent(semester)}`
    ),
  getScheduleRange: (start: string, end: string, semester = "current") =>
    request<ScheduleRangeResponse>(
      `/api/v1/schedule/range?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&semester=${encodeURIComponent(semester)}`
    ),
  getWidgetSummary: (dateStr?: string, semester = "current") => {
    const qs = new URLSearchParams({ semester });
    if (dateStr) qs.set("date", dateStr);
    return request<WidgetSummaryResponse>(`/api/v1/schedule/widget-summary?${qs.toString()}`);
  },
  listTimetable: (semester = "current") =>
    request<{
      items: TimetableSlot[];
      lunch_break: { start_time: string; end_time: string; label: string };
    }>(`/api/v1/schedule/timetable?semester=${encodeURIComponent(semester)}`),
  createTimetableSlot: (payload: {
    course_id: number;
    day_of_week: number;
    start_time: string;
    duration_hours: 1 | 2;
    class_type: ClassType;
    room?: string | null;
  }) =>
    request<TimetableSlot>("/api/v1/schedule/timetable", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteTimetableSlot: (slotId: number) =>
    request<{ deleted: boolean; id: number }>(`/api/v1/schedule/timetable/${slotId}`, {
      method: "DELETE",
    }),
  createExtraClass: (payload: {
    course_id: number;
    class_date: string;
    start_time: string;
    duration_hours: 1 | 2;
    class_type: ClassType;
    room?: string | null;
    note?: string | null;
  }) =>
    request<ScheduleSession>("/api/v1/schedule/extra-classes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteExtraClass: (extraId: number) =>
    request<{ deleted: boolean; id: number }>(`/api/v1/schedule/extra-classes/${extraId}`, {
      method: "DELETE",
    }),
  upsertAttendance: (payload: {
    class_date: string;
    timetable_slot_id?: number | null;
    extra_class_id?: number | null;
    status: AttendanceStatus | null;
    note?: string | null;
  }) =>
    request<{
      ok: boolean;
      session_key: string;
      status: AttendanceStatus | null;
      course_summary: CourseAttendanceSummary;
    }>("/api/v1/schedule/attendance", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  getAttendanceSummary: (semester = "current") =>
    request<AttendanceSummaryResponse>(
      `/api/v1/schedule/attendance/summary?semester=${encodeURIComponent(semester)}`
    ),

  listHolidays: () => request<{ items: AcademicHoliday[] }>("/api/v1/schedule/holidays"),
  createHoliday: (payload: {
    start_date: string;
    end_date?: string | null;
    name: string;
    source?: "manual" | "image";
  }) =>
    request<{ items: AcademicHoliday[] }>("/api/v1/schedule/holidays", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteHoliday: (holidayId: number) =>
    request<{ deleted: boolean; id: number }>(`/api/v1/schedule/holidays/${holidayId}`, {
      method: "DELETE",
    }),
  extractHolidaysFromImage: (payload: {
    image_base64: string;
    mime_type: string;
    default_year?: number;
    auto_save?: boolean;
  }) =>
    request<{ extracted: Array<{ date: string; name: string }>; saved_count: number }>(
      "/api/v1/schedule/holidays/extract-image",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  getPushStatus: () =>
    request<{
      configured: boolean;
      subscription_count: number;
      mobile_token_count?: number;
    }>("/api/v1/push/status"),
  registerMobilePushToken: (payload: {
    token: string;
    platform: "android" | "ios";
    device_name?: string | null;
  }) =>
    request<{ ok: boolean; mobile_token_count: number }>("/api/v1/push/mobile/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  unregisterMobilePushToken: (token?: string | null) =>
    request<{ ok: boolean; mobile_token_count: number }>("/api/v1/push/mobile/unregister", {
      method: "POST",
      body: JSON.stringify({ token: token || null }),
    }),
  sendTestPush: () =>
    request<{ delivered: number; failed: number; detail?: string | null }>("/api/v1/push/test", {
      method: "POST",
    }),
  sendDailyPushNow: (kind: "morning_brief" | "attendance_nudge") =>
    request<{
      sent: boolean;
      skipped_reason: string | null;
      title: string | null;
      body: string | null;
      delivered: number;
      failed: number;
      detail: string | null;
    }>("/api/v1/push/daily/send-now", {
      method: "POST",
      body: JSON.stringify({ kind }),
    }),
};
