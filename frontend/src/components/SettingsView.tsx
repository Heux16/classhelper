import { BellOff, BellRing, Send } from "lucide-react";
import type {
  AuthUser,
  Course,
  DiscoveredSender,
  UserPreferences,
} from "../api/client";
import type { PushState } from "../hooks/usePushNotifications";
import { GmailFacultySection } from "./GmailFacultySection";
import { SemesterOrganizer } from "./SemesterOrganizer";

interface SettingsViewProps {
  user: AuthUser;
  courses: Course[];
  removedCourses: Course[];
  preferences: UserPreferences | null;
  organizerInitialFilter?: string;
  push: PushState;
  onUpdatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  onUpdateCourse: (
    courseId: number,
    patch: { is_muted?: boolean; semester?: string | null }
  ) => Promise<void>;
  onBulkAssignSemester: (courseIds: number[], semester: string | null) => Promise<void>;
  onDeleteCourse: (courseId: number, courseName: string) => Promise<void>;
  onBulkDeleteCourses: (courseIds: number[]) => Promise<void>;
  onRestoreCourse: (courseId: number, semester?: string | null) => Promise<void>;
  onCreateGmailSubject: (payload: {
    name: string;
    faculty_email: string;
    semester?: string | null;
    subject_keywords?: string | null;
  }) => Promise<void>;
  onDiscoverGmailSenders: () => Promise<DiscoveredSender[]>;
  onSyncGmail: () => Promise<void>;
  onRescanGmailSubject: (courseId: number, name: string) => Promise<void>;
  onLogout: () => void;
}

const REMINDER_PRESETS = [48, 24, 6, 2, 1];
const SYNC_INTERVALS = [5, 15, 30, 60];

export function SettingsView({
  user,
  courses,
  removedCourses,
  preferences,
  organizerInitialFilter = "all",
  push,
  onUpdatePreferences,
  onUpdateCourse,
  onBulkAssignSemester,
  onDeleteCourse,
  onBulkDeleteCourses,
  onRestoreCourse,
  onCreateGmailSubject,
  onDiscoverGmailSenders,
  onSyncGmail,
  onRescanGmailSubject,
  onLogout,
}: SettingsViewProps) {
  const toggleReminderHour = (hour: number) => {
    if (!preferences) return;
    const exists = preferences.reminder_hours.includes(hour);
    const next = exists
      ? preferences.reminder_hours.filter((h) => h !== hour)
      : [...preferences.reminder_hours, hour].sort((a, b) => b - a);
    void onUpdatePreferences({ reminder_hours: next });
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-medium tracking-tight text-[#14211D]">
          Settings
        </h1>
        <p className="mt-1 text-xs text-[#52625D]">
          Organize subjects by semester, choose your current semester, and manage alerts
        </p>
      </div>

      {/* Semesters & Subject Categorization */}
      {preferences ? (
        <SemesterOrganizer
          courses={courses}
          removedCourses={removedCourses}
          preferences={preferences}
          initialFilter={organizerInitialFilter}
          onUpdatePreferences={onUpdatePreferences}
          onUpdateCourse={onUpdateCourse}
          onBulkAssignSemester={onBulkAssignSemester}
          onDeleteCourse={onDeleteCourse}
          onBulkDeleteCourses={onBulkDeleteCourses}
          onRestoreCourse={onRestoreCourse}
        />
      ) : null}

      {/* Gmail Faculty Tracking */}
      <GmailFacultySection
        gmailConnected={Boolean(user.gmail_connected)}
        courses={courses}
        preferences={preferences}
        onCreateSubject={onCreateGmailSubject}
        onDiscoverSenders={onDiscoverGmailSenders}
        onSyncGmail={onSyncGmail}
        onRescanSubject={onRescanGmailSubject}
      />

      {/* Browser Push Section */}
      <section className="border border-[#D9E0DB] bg-white">
        <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[#14211D]">Browser push alerts</h2>
        </div>
        <div className="space-y-4 px-5 py-4">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-[#14211D]">
                {push.mode === "webpush"
                  ? "Background push alerts are active on this browser"
                  : push.mode === "local"
                    ? "Desktop alerts active while ClassHelper is open"
                    : "Receive alerts even when this tab is in the background"}
              </p>
              <p className="mt-0.5 text-xs text-[#52625D]">
                {!push.supported
                  ? "Your browser does not support desktop or Web Push notifications."
                  : push.permission === "denied"
                    ? "Permission is blocked in browser site settings. Allow notifications for localhost and try again."
                    : push.mode === "local"
                      ? "Live alerts pop in this browser while ClassHelper stays open. Background push was unavailable or blocked by browser settings."
                      : !push.configured
                        ? "Desktop alerts work while the tab is open; background push requires server VAPID keys."
                        : `Active background push devices registered for this account: ${push.serverSubscriptionCount}`}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {push.mode === "webpush" ? (
                <button
                  type="button"
                  onClick={() => void push.disable()}
                  disabled={push.busy}
                  className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3.5 py-2 text-xs font-medium text-[#14211D] hover:border-[#B91C1C] hover:text-[#B91C1C] disabled:opacity-50"
                >
                  <BellOff className="h-3.5 w-3.5" />
                  <span>Disable on this device</span>
                </button>
              ) : push.mode === "local" ? (
                <>
                  <button
                    type="button"
                    onClick={() => void push.enable()}
                    disabled={push.busy}
                    className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                  >
                    <BellRing className="h-3.5 w-3.5" />
                    <span>Retry background push</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void push.disable()}
                    disabled={push.busy}
                    className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3.5 py-2 text-xs font-medium text-[#14211D] hover:border-[#B91C1C] hover:text-[#B91C1C] disabled:opacity-50"
                  >
                    <BellOff className="h-3.5 w-3.5" />
                    <span>Disable on this device</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void push.enable()}
                  disabled={push.busy || !push.supported}
                  className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                >
                  <BellRing className="h-3.5 w-3.5" />
                  <span>Enable browser alerts</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void push.sendTest()}
                disabled={
                  push.busy || (push.mode === "off" && push.serverSubscriptionCount === 0)
                }
                className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-[#F7F8F5] px-3.5 py-2 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send test alert</span>
              </button>
            </div>
          </div>

          {push.error ? (
            <p className="border-l-4 border-l-[#B91C1C] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#B91C1C]">
              {push.error}
            </p>
          ) : null}
          {push.lastResult ? (
            <p className="border-l-4 border-l-[#0F6B54] bg-[#E6F2EE] px-3.5 py-2.5 text-xs text-[#0F6B54]">
              {push.lastResult}
            </p>
          ) : null}
        </div>
      </section>

      {/* Reminder windows & notification categories */}
      {preferences ? (
        <section className="border border-[#D9E0DB] bg-white">
          <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-5 py-3.5">
            <h2 className="text-sm font-semibold text-[#14211D]">
              Deadlines and sync schedule
            </h2>
          </div>

          <div className="divide-y divide-[#D9E0DB]">
            <div className="px-5 py-4">
              <p className="text-sm font-medium text-[#14211D]">
                Remind me before an assignment deadline
              </p>
              <p className="mt-0.5 text-xs text-[#52625D]">
                Select one or more countdown windows for assignments you have not turned in yet.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {REMINDER_PRESETS.map((hour) => {
                  const active = preferences.reminder_hours.includes(hour);
                  return (
                    <button
                      key={hour}
                      type="button"
                      onClick={() => toggleReminderHour(hour)}
                      className={`tabular-nums border px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                          : "border-[#D9E0DB] bg-white text-[#52625D] hover:text-[#14211D]"
                      }`}
                    >
                      {hour}h before due
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center">
              <div>
                <p className="text-sm font-medium text-[#14211D]">
                  Background Classroom check interval
                </p>
                <p className="mt-0.5 text-xs text-[#52625D]">
                  How frequently ClassHelper polls Google Classroom while running.
                </p>
              </div>
              <select
                aria-label="Sync interval"
                value={preferences.sync_interval_minutes}
                onChange={(e) =>
                  void onUpdatePreferences({
                    sync_interval_minutes: Number(e.target.value),
                  })
                }
                className="border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D]"
              >
                {SYNC_INTERVALS.map((mins) => (
                  <option key={mins} value={mins}>
                    Every {mins} minutes
                  </option>
                ))}
              </select>
            </div>

            <div className="px-5 py-4">
              <p className="text-sm font-medium text-[#14211D]">Alert categories</p>
              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {(
                  [
                    ["notify_new_assignments", "New assignments"],
                    ["notify_deadline_changes", "Deadline changes"],
                    ["notify_reminders", "Upcoming due reminders"],
                    ["notify_announcements", "Teacher announcements"],
                    ["notify_materials", "Course materials"],
                  ] as Array<[keyof UserPreferences, string]>
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex cursor-pointer items-center justify-between border border-[#D9E0DB] bg-[#F7F8F5] px-3.5 py-2.5 text-xs font-medium text-[#14211D]"
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(preferences[key])}
                      onChange={(e) =>
                        void onUpdatePreferences({ [key]: e.target.checked })
                      }
                      className="h-4 w-4 accent-[#0F6B54]"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Account info */}
      <section className="flex flex-col justify-between gap-4 border border-[#D9E0DB] bg-white px-5 py-4 sm:flex-row sm:items-center">
        <div>
          <p className="text-sm font-semibold text-[#14211D]">{user.name}</p>
          <p className="text-xs text-[#52625D]">
            Connected as {user.email} (institution suffix {user.allowed_email_suffix || "any"})
          </p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="border border-[#D9E0DB] px-4 py-2 text-xs font-medium text-[#B91C1C] hover:border-[#B91C1C] hover:bg-[#FEF2F2]"
        >
          Sign out
        </button>
      </section>
    </div>
  );
}
