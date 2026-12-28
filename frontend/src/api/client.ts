const rawApiBase = import.meta.env.VITE_API_BASE_URL;
export const API_BASE_URL = (
  rawApiBase !== undefined
    ? rawApiBase
    : import.meta.env.DEV
      ? "http://localhost:8000"
      : ""
).replace(/\/+$/, "");

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  picture_url: string | null;
  initial_sync_completed: boolean;
  last_synced_at: string | null;
  last_sync_error: string | null;
  unread_count: number;
  allowed_email_suffix: string;
  gmail_connected?: boolean;
}

export interface Course {
  id: number;
  google_course_id: string;
  name: string;
  section: string | null;
  room: string | null;
  alternate_link: string | null;
  course_state: string;
  color_index: number;
  semester: string | null;
  source?: "classroom" | "gmail" | "manual";
  faculty_email?: string | null;
  subject_keywords?: string | null;
  is_muted: boolean;
  is_removed?: boolean;
  active_assignments: number;
  missing_assignments: number;
  turned_in_assignments: number;
  announcements: number;
  materials: number;
}

export interface Attachment {
  type: "drive_file" | "youtube" | "link" | "form" | string;
  title: string;
  url: string;
  thumbnail_url: string | null;
}

export type DerivedStatus =
  | "missing"
  | "due_soon"
  | "upcoming"
  | "no_due_date"
  | "turned_in"
  | "graded";

export interface Assignment {
  id: number;
  course_id: number;
  course_name: string;
  course_section: string | null;
  course_color_index: number;
  course_semester?: string | null;
  source?: "classroom" | "gmail" | "manual";
  google_coursework_id: string;
  title: string;
  description: string | null;
  work_type: string;
  alternate_link: string | null;
  max_points: number | null;
  due_at: string | null;
  has_due_time: boolean;
  manual_done?: boolean;
  user_edited_due?: boolean;
  submission_state: string;
  late: boolean;
  assigned_grade: number | null;
  derived_status: DerivedStatus;
  attachments: Attachment[];
  created_at: string | null;
  updated_at: string | null;
}

export interface Announcement {
  id: number;
  course_id: number;
  course_name: string;
  course_section: string | null;
  course_color_index: number;
  course_semester?: string | null;
  text: string;
  alternate_link: string | null;
  attachments: Attachment[];
  posted_at: string | null;
}

export interface CourseMaterial {
  id: number;
  course_id: number;
  course_name: string;
  course_section: string | null;
  course_color_index: number;
  course_semester?: string | null;
  title: string;
  description: string | null;
  alternate_link: string | null;
  attachments: Attachment[];
  posted_at: string | null;
}

export type NotificationKind =
  | "new_assignment"
  | "deadline_changed"
  | "deadline_reminder"
  | "new_announcement"
  | "new_material"
  | "sync_summary"
  | "morning_brief"
  | "attendance_nudge";

export interface AppNotification {
  id: number;
  course_id: number | null;
  course_name: string | null;
  course_color_index: number | null;
  course_semester?: string | null;
  kind: NotificationKind;
  title: string;
  body: string;
  target_url: string | null;
  entity_type: "assignment" | "announcement" | "material" | null;
  entity_id: number | null;
  is_read: boolean;
  created_at: string | null;
}

export interface UserPreferences {
  reminder_hours: number[];
  notify_new_assignments: boolean;
  notify_deadline_changes: boolean;
  notify_announcements: boolean;
  notify_materials: boolean;
  notify_reminders: boolean;
  sync_interval_minutes: number;
  current_semester: string | null;
  semesters: string[];
  morning_brief_enabled: boolean;
  morning_brief_time: string;
  attendance_nudge_enabled: boolean;
  attendance_nudge_time: string;
  timezone_offset_minutes: number;
}

export interface SyncStats {
  courses: number;
  new_assignments: number;
  deadline_changes: number;
  new_announcements: number;
  new_materials: number;
  reminders_sent: number;
  last_synced_at: string;
  gmail_subjects?: number;
}

export interface DiscoveredSender {
  email: string;
  name: string;
  sample_subject: string;
  last_received_at: string;
  message_count: number;
}

export type ClassType = "lecture" | "lab" | "tutorial";
export type AttendanceStatus = "present" | "absent" | "cancelled";

export interface TimetableSlot {
  id: number;
  course_id: number;
  course_name: string;
  course_color_index: number;
  course_semester: string | null;
  day_of_week: number;
  day_name: string;
  start_time: string;
  end_time: string;
  duration_hours: 1 | 2;
  class_type: ClassType;
  room: string | null;
}

export interface AcademicHoliday {
  id: number;
  date: string;
  name: string;
  source: "manual" | "image";
}

export interface ScheduleSession {
  session_key: string;
  kind: "regular" | "extra";
  timetable_slot_id: number | null;
  extra_class_id: number | null;
  course_id: number;
  course_name: string;
  course_color_index: number;
  course_semester: string | null;
  start_time: string;
  end_time: string;
  duration_hours: 1 | 2;
  class_type: ClassType;
  room: string | null;
  note: string | null;
  is_holiday_skipped: boolean;
  attendance_status: AttendanceStatus | null;
}

export interface DayScheduleResponse {
  date: string;
  day_of_week: number;
  day_name: string;
  holiday: AcademicHoliday | null;
  lunch_break: {
    start_time: string;
    end_time: string;
    label: string;
  };
  sessions: ScheduleSession[];
}

export interface AttendanceMetric {
  attended: number;
  absent: number;
  cancelled: number;
  held: number;
  percentage: number | null;
  status: "safe" | "borderline" | "danger" | "none";
  safe_to_miss: number;
  need_to_attend: number;
  message: string;
}

export interface CourseAttendanceSummary {
  course_id: number;
  course_name: string;
  course_color_index: number;
  course_semester: string | null;
  by_hours: AttendanceMetric;
  by_sessions: AttendanceMetric;
}

export interface AttendanceSummaryResponse {
  items: CourseAttendanceSummary[];
  overall_by_hours: AttendanceMetric;
  overall_by_sessions: AttendanceMetric;
}

export interface RangeExtraClass extends ScheduleSession {
  id: number;
  class_date: string;
}

export interface ScheduleRangeResponse {
  start: string;
  end: string;
  extra_classes: RangeExtraClass[];
  attendance: Record<string, AttendanceStatus>;
}

export interface CalendarFeedInfo {
  feed_url: string;
  deadlines_only_url: string;
  download_url: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") {
        detail = data.detail;
      }
    } catch {
      // ignore non-json error bodies
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export function getGoogleLoginUrl(): string {
  return `${API_BASE_URL}/api/v1/auth/google/login`;
}

export const api = {
  getMe: () => request<AuthUser>("/api/v1/auth/me"),
  logout: () => request<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }),
  triggerSync: () => request<SyncStats>("/api/v1/sync", { method: "POST" }),
  listCourses: (semester = "all", includeRemoved = false) => {
    const qs = new URLSearchParams();
    if (semester) qs.set("semester", semester);
    if (includeRemoved) qs.set("include_removed", "true");
    return request<{ items: Course[] }>(`/api/v1/courses?${qs.toString()}`);
  },
  updateCourse: (
    courseId: number,
    patch: { is_muted?: boolean; semester?: string | null }
  ) =>
    request<{ id: number; name: string; is_muted: boolean; semester: string | null }>(
      `/api/v1/courses/${courseId}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      }
    ),
  bulkAssignSemester: (courseIds: number[], semester: string | null) =>
    request<{ updated: number; semester: string | null }>(
      "/api/v1/courses/bulk-semester",
      {
        method: "POST",
        body: JSON.stringify({ course_ids: courseIds, semester }),
      }
    ),
  deleteCourse: (courseId: number) =>
    request<{ deleted: number; id: number }>(`/api/v1/courses/${courseId}`, {
      method: "DELETE",
    }),
  bulkDeleteCourses: (courseIds: number[]) =>
    request<{ deleted: number }>("/api/v1/courses/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ course_ids: courseIds }),
    }),
  restoreCourse: (courseId: number, semester?: string | null) =>
    request<{ id: number; name: string; is_removed: boolean; semester: string | null }>(
      `/api/v1/courses/${courseId}/restore`,
      {
        method: "POST",
        body: JSON.stringify(semester !== undefined ? { semester } : {}),
      }
    ),
  createManualAssignment: (payload: {
    title: string;
    course_id?: number | null;
    work_type: "EXAM" | "QUIZ" | "LAB" | "VIVA" | "PERSONAL" | "ASSIGNMENT";
    due_at?: string | null;
    has_due_time?: boolean;
    description?: string | null;
  }) =>
    request<Assignment>("/api/v1/assignments", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteManualAssignment: (assignmentId: number) =>
    request<{ deleted: boolean; id: number }>(`/api/v1/assignments/${assignmentId}`, {
      method: "DELETE",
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
  reclassifyAssignment: (assignmentId: number, target: "material" | "announcement") =>
    request<{ ok: boolean; target: string; new_id: number }>(
      `/api/v1/assignments/${assignmentId}/reclassify`,
      {
        method: "POST",
        body: JSON.stringify({ target }),
      }
    ),
  discoverGmailSenders: () =>
    request<{ items: DiscoveredSender[] }>("/api/v1/gmail/discover-senders"),
  createGmailSubject: (payload: {
    name: string;
    faculty_email: string;
    semester?: string | null;
    subject_keywords?: string | null;
  }) =>
    request<{ course: Course; sync: Record<string, unknown> }>("/api/v1/gmail/subjects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateGmailSubject: (
    courseId: number,
    patch: {
      name?: string;
      faculty_email?: string;
      subject_keywords?: string | null;
      semester?: string | null;
      is_muted?: boolean;
    }
  ) =>
    request<Course>(`/api/v1/gmail/subjects/${courseId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  triggerGmailSync: () =>
    request<{
      skipped: boolean;
      gmail_subjects: number;
      new_assignments: number;
      new_announcements: number;
      new_materials: number;
      reminders_sent: number;
    }>("/api/v1/gmail/sync", { method: "POST" }),
  rescanGmailSubject: (courseId: number) =>
    request<{ status: string; course_id: number; stats?: Record<string, unknown> }>(
      `/api/v1/gmail/subjects/${courseId}/rescan`,
      { method: "POST" }
    ),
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
  listAnnouncements: (params?: {
    courseId?: number | null;
    semester?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.courseId) qs.set("course_id", String(params.courseId));
    if (params?.semester) qs.set("semester", params.semester);
    if (params?.search?.trim()) qs.set("search", params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: Announcement[] }>(`/api/v1/announcements${suffix}`);
  },
  listMaterials: (params?: {
    courseId?: number | null;
    semester?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.courseId) qs.set("course_id", String(params.courseId));
    if (params?.semester) qs.set("semester", params.semester);
    if (params?.search?.trim()) qs.set("search", params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: CourseMaterial[] }>(`/api/v1/materials${suffix}`);
  },
  listNotifications: (params?: {
    unreadOnly?: boolean;
    kind?: string;
    semester?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.unreadOnly) qs.set("unread_only", "true");
    if (params?.kind) qs.set("kind", params.kind);
    if (params?.semester) qs.set("semester", params.semester);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: AppNotification[]; unread_count: number }>(
      `/api/v1/notifications${suffix}`
    );
  },
  markNotificationRead: (id: number, semester?: string) => {
    const qs = semester ? `?semester=${encodeURIComponent(semester)}` : "";
    return request<{ item: AppNotification; unread_count: number }>(
      `/api/v1/notifications/${id}/read${qs}`,
      { method: "POST" }
    );
  },
  markAllNotificationsRead: (semester?: string) => {
    const qs = semester ? `?semester=${encodeURIComponent(semester)}` : "";
    return request<{ updated: number; unread_count: number }>(
      `/api/v1/notifications/read-all${qs}`,
      {
        method: "POST",
      }
    );
  },
  getVapidPublicKey: () =>
    request<{ publicKey: string; configured: boolean }>("/api/v1/push/vapid-public-key"),
  getPushStatus: () =>
    request<{ configured: boolean; subscription_count: number }>("/api/v1/push/status"),
  subscribePush: (subscription: PushSubscriptionJSON) =>
    request<{ ok: boolean; subscription_count: number }>("/api/v1/push/subscribe", {
      method: "POST",
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        keys: subscription.keys,
      }),
    }),
  unsubscribePush: (endpoint?: string) =>
    request<{ ok: boolean; subscription_count: number }>("/api/v1/push/unsubscribe", {
      method: "POST",
      body: JSON.stringify({ endpoint: endpoint || null }),
    }),
  sendTestPush: () =>
    request<{ delivered: number; failed: number; detail?: string | null }>(
      "/api/v1/push/test",
      { method: "POST" }
    ),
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
  getPreferences: () => request<UserPreferences>("/api/v1/preferences"),
  updatePreferences: (patch: Partial<UserPreferences>) =>
    request<UserPreferences>("/api/v1/preferences", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  getDaySchedule: (dateStr: string, semester = "current") => {
    const qs = new URLSearchParams();
    qs.set("date", dateStr);
    if (semester) qs.set("semester", semester);
    return request<DayScheduleResponse>(`/api/v1/schedule/day?${qs.toString()}`);
  },
  getScheduleRange: (start: string, end: string, semester = "current") => {
    const qs = new URLSearchParams();
    qs.set("start", start);
    qs.set("end", end);
    if (semester) qs.set("semester", semester);
    return request<ScheduleRangeResponse>(`/api/v1/schedule/range?${qs.toString()}`);
  },
  getCalendarFeedUrl: () => request<CalendarFeedInfo>("/api/v1/calendar/feed-url"),
  listTimetable: (semester = "current") => {
    const qs = new URLSearchParams();
    if (semester) qs.set("semester", semester);
    return request<{
      items: TimetableSlot[];
      lunch_break: { start_time: string; end_time: string; label: string };
    }>(`/api/v1/schedule/timetable?${qs.toString()}`);
  },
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
  updateTimetableSlot: (
    slotId: number,
    patch: {
      course_id?: number;
      day_of_week?: number;
      start_time?: string;
      duration_hours?: 1 | 2;
      class_type?: ClassType;
      room?: string | null;
    }
  ) =>
    request<TimetableSlot>(`/api/v1/schedule/timetable/${slotId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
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
  getAttendanceSummary: (semester = "current") => {
    const qs = new URLSearchParams();
    if (semester) qs.set("semester", semester);
    return request<AttendanceSummaryResponse>(
      `/api/v1/schedule/attendance/summary?${qs.toString()}`
    );
  },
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
  bulkSaveHolidays: (
    items: Array<{ date: string; name: string; source?: "manual" | "image" }>
  ) =>
    request<{ saved: number; items: AcademicHoliday[] }>("/api/v1/schedule/holidays/bulk", {
      method: "POST",
      body: JSON.stringify({ items }),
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
    request<{
      extracted: Array<{ date: string; name: string }>;
      saved_count: number;
    }>("/api/v1/schedule/holidays/extract-image", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
