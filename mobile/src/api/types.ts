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

export type ManualWorkType = "EXAM" | "QUIZ" | "LAB" | "VIVA" | "ASSIGNMENT" | "PERSONAL";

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
  course_semester?: string | null;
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
  course_semester?: string | null;
  by_hours?: AttendanceMetric;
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

export interface WidgetDeadlineItem {
  id: number;
  course_id: number;
  course_name: string;
  course_color_index: number;
  title: string;
  work_type: string;
  due_at: string | null;
  has_due_time: boolean;
  derived_status: DerivedStatus;
  is_done: boolean;
}

export interface WidgetWeekDay {
  date: string;
  day_of_week: number;
  day_short: string;
  day_number: number;
  is_today: boolean;
  holiday: AcademicHoliday | null;
  classes: ScheduleSession[];
  deadlines: WidgetDeadlineItem[];
  crunch_day: boolean;
}

export interface WidgetSummaryResponse {
  generated_at: string;
  today_date: string;
  timezone_offset_minutes: number;
  current_semester: string | null;
  today: {
    date: string;
    day_of_week: number;
    day_name: string;
    holiday: AcademicHoliday | null;
    sessions: ScheduleSession[];
  } | null;
  week: {
    start_date: string;
    end_date: string;
    label: string;
    days: WidgetWeekDay[];
  };
  deadlines: WidgetDeadlineItem[];
  attendance: {
    overall_by_sessions: AttendanceMetric;
    low_count: number;
    courses: CourseAttendanceSummary[];
  };
}
