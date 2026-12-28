import {
  Bell,
  Calendar,
  CalendarClock,
  CalendarDays,
  FolderOpen,
  LogOut,
  Megaphone,
  RefreshCw,
  Settings,
} from "lucide-react";
import type { ReactNode } from "react";
import type { AuthUser, Course } from "../api/client";
import { formatRelativeTime, getCourseColor } from "../utils/time";

export type ActiveTab =
  | "calendar"
  | "deadlines"
  | "schedule"
  | "notifications"
  | "announcements"
  | "materials"
  | "settings";

interface AppShellProps {
  user: AuthUser;
  courses: Course[];
  totalCourseCount: number;
  uncategorizedCount: number;
  semesters: string[];
  currentSemester: string | null;
  semesterScope: string;
  onChangeSemesterScope: (scope: string) => void;
  onOpenOrganizer: () => void;
  onOpenUncategorized: () => void;
  selectedCourseId: number | null;
  onSelectCourse: (courseId: number | null) => void;
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  unreadCount: number;
  syncing: boolean;
  onSyncNow: () => void;
  onLogout: () => void;
  nowMs: number;
  children: ReactNode;
}

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  icon: typeof CalendarClock;
}> = [
  { id: "calendar", label: "Calendar", icon: Calendar },
  { id: "deadlines", label: "Deadlines", icon: CalendarClock },
  { id: "schedule", label: "Schedule", icon: CalendarDays },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "announcements", label: "Announcements", icon: Megaphone },
  { id: "materials", label: "Materials", icon: FolderOpen },
  { id: "settings", label: "Settings", icon: Settings },
];

export function AppShell({
  user,
  courses,
  totalCourseCount,
  uncategorizedCount,
  semesters,
  currentSemester,
  semesterScope,
  onChangeSemesterScope,
  onOpenOrganizer,
  onOpenUncategorized,
  selectedCourseId,
  onSelectCourse,
  activeTab,
  onSelectTab,
  unreadCount,
  syncing,
  onSyncNow,
  onLogout,
  nowMs,
  children,
}: AppShellProps) {
  return (
    <div className="min-h-screen bg-[#F7F8F5] text-[#14211D] md:flex">
      {/* Desktop persistent left rail */}
      <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-[#D9E0DB] bg-[#EEF1EC] md:flex">
        <div className="flex flex-col">
          <div className="border-b border-[#D9E0DB] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-7 w-7 items-center justify-center bg-[#0F6B54] text-xs font-semibold text-white">
                CH
              </span>
              <span className="font-display text-lg font-semibold tracking-tight">
                ClassHelper
              </span>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onSyncNow}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#14211D] transition-colors hover:border-[#0F6B54] hover:text-[#0F6B54] disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                <span>{syncing ? "Syncing" : "Sync now"}</span>
              </button>
              <span className="tabular-nums text-[11px] text-[#52625D]">
                {formatRelativeTime(user.last_synced_at, nowMs)}
              </span>
            </div>
          </div>

          <nav aria-label="Primary navigation" className="border-b border-[#D9E0DB] p-2.5">
            <ul className="space-y-0.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onSelectTab(item.id)}
                      className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm transition-colors ${
                        active
                          ? "border-l-2 border-l-[#0F6B54] bg-white font-semibold text-[#14211D]"
                          : "text-[#52625D] hover:bg-white/60 hover:text-[#14211D]"
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon
                          className={`h-4 w-4 ${active ? "text-[#0F6B54]" : "text-[#52625D]"}`}
                        />
                        <span>{item.label}</span>
                      </span>
                      {item.id === "notifications" && unreadCount > 0 ? (
                        <span className="tabular-nums bg-[#0F6B54] px-1.5 py-0.5 text-[11px] font-semibold text-white">
                          {unreadCount}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          {totalCourseCount > 0 ? (
            <div className="p-3">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-medium text-[#52625D]">Courses</span>
                <button
                  type="button"
                  onClick={onOpenOrganizer}
                  className="text-[11px] font-medium text-[#0F6B54] hover:underline"
                >
                  Organize
                </button>
              </div>

              <div className="mb-2.5 px-1">
                <select
                  aria-label="Filter by semester"
                  value={semesterScope}
                  onChange={(e) => onChangeSemesterScope(e.target.value)}
                  className="w-full border border-[#D9E0DB] bg-white px-2 py-1.5 text-xs font-medium text-[#14211D]"
                >
                  {currentSemester ? (
                    <option value="current">Current ({currentSemester})</option>
                  ) : (
                    <option value="current">All semesters</option>
                  )}
                  {currentSemester ? <option value="all">All semesters</option> : null}
                  <option value="uncategorized">Uncategorized</option>
                  {semesters
                    .filter((sem) => sem !== currentSemester)
                    .map((sem) => (
                      <option key={sem} value={sem}>
                        {sem}
                      </option>
                    ))}
                </select>
              </div>

              {currentSemester && uncategorizedCount > 0 ? (
                <div className="mb-2.5 flex items-center justify-between gap-2 border border-[#0F6B54]/25 bg-[#E6F2EE] px-2.5 py-1.5 text-[11px]">
                  <span className="text-[#14211D]">
                    {uncategorizedCount} uncategorized subject
                    {uncategorizedCount === 1 ? "" : "s"}
                  </span>
                  <button
                    type="button"
                    onClick={onOpenUncategorized}
                    className="shrink-0 font-semibold text-[#0F6B54] hover:underline"
                  >
                    Review
                  </button>
                </div>
              ) : null}

              {courses.length === 0 ? (
                <div className="border border-[#D9E0DB] bg-white px-2.5 py-2.5 text-[11px] text-[#52625D]">
                  <p>No subjects in this semester yet.</p>
                  <button
                    type="button"
                    onClick={onOpenOrganizer}
                    className="mt-1.5 font-medium text-[#0F6B54] hover:underline"
                  >
                    Assign subjects
                  </button>
                </div>
              ) : (
                <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                  <li>
                    <button
                      type="button"
                      onClick={() => onSelectCourse(null)}
                      className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs transition-colors ${
                        selectedCourseId === null
                          ? "bg-white font-semibold text-[#14211D]"
                          : "text-[#52625D] hover:bg-white/60 hover:text-[#14211D]"
                      }`}
                    >
                      <span>All shown courses</span>
                      <span className="tabular-nums text-[11px] text-[#52625D]">
                        {courses.length}
                      </span>
                    </button>
                  </li>
                  {courses.map((course) => {
                    const selected = selectedCourseId === course.id;
                    const swatch = getCourseColor(course.color_index);
                    return (
                      <li key={course.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectCourse(selected ? null : course.id);
                            if (activeTab === "notifications" || activeTab === "settings") {
                              onSelectTab("deadlines");
                            }
                          }}
                          className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                            selected
                              ? "bg-white font-semibold text-[#14211D]"
                              : "text-[#52625D] hover:bg-white/60 hover:text-[#14211D]"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: swatch }}
                            />
                            <span className="truncate">{course.name}</span>
                          </span>
                          {course.active_assignments > 0 ? (
                            <span className="tabular-nums shrink-0 text-[11px] text-[#52625D]">
                              {course.active_assignments}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : null}
        </div>

        <div className="border-t border-[#D9E0DB] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[#14211D]">{user.name}</p>
              <p className="truncate text-[11px] text-[#52625D]">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              title="Sign out"
              aria-label="Sign out"
              className="border border-[#D9E0DB] bg-white p-1.5 text-[#52625D] hover:border-[#B91C1C] hover:text-[#B91C1C]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile header */}
      <header className="sticky top-0 z-30 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3 md:hidden">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center bg-[#0F6B54] text-[11px] font-semibold text-white">
              CH
            </span>
            <span className="font-display text-base font-semibold">ClassHelper</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSyncNow}
              disabled={syncing}
              className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              <span>{syncing ? "Syncing" : "Sync"}</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              className="border border-[#D9E0DB] bg-white p-1.5 text-[#52625D]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {totalCourseCount > 0 ? (
          <div className="mt-2.5 flex items-center gap-2">
            <select
              aria-label="Mobile semester filter"
              value={semesterScope}
              onChange={(e) => onChangeSemesterScope(e.target.value)}
              className="min-w-0 flex-1 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D]"
            >
              {currentSemester ? (
                <option value="current">Current ({currentSemester})</option>
              ) : (
                <option value="current">All semesters</option>
              )}
              {currentSemester ? <option value="all">All semesters</option> : null}
              <option value="uncategorized">Uncategorized</option>
              {semesters
                .filter((sem) => sem !== currentSemester)
                .map((sem) => (
                  <option key={sem} value={sem}>
                    {sem}
                  </option>
                ))}
            </select>
            <button
              type="button"
              onClick={onOpenOrganizer}
              className="shrink-0 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#0F6B54]"
            >
              Organize
            </button>
          </div>
        ) : null}
        {totalCourseCount > 0 && currentSemester && uncategorizedCount > 0 ? (
          <div className="mt-2 flex items-center justify-between border border-[#0F6B54]/25 bg-[#E6F2EE] px-2.5 py-1.5 text-[11px]">
            <span className="text-[#14211D]">
              {uncategorizedCount} new uncategorized subject
              {uncategorizedCount === 1 ? "" : "s"}
            </span>
            <button
              type="button"
              onClick={onOpenUncategorized}
              className="font-semibold text-[#0F6B54] hover:underline"
            >
              Review
            </button>
          </div>
        ) : null}
      </header>

      {/* Main workspace */}
      <main className="min-w-0 flex-1 pb-20 md:pb-10">
        <div className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-8">{children}</div>
      </main>

      {/* Mobile bottom tab bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-7 border-t border-[#D9E0DB] bg-white md:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] ${
                active ? "font-semibold text-[#0F6B54]" : "text-[#52625D]"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
              {item.id === "notifications" && unreadCount > 0 ? (
                <span className="tabular-nums absolute top-1 right-3 rounded-full bg-[#0F6B54] px-1 text-[10px] font-semibold text-white">
                  {unreadCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
