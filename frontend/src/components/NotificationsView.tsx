import {
  Bell,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCheck,
  ExternalLink,
  FolderOpen,
  Megaphone,
  Sun,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { AppNotification, NotificationKind } from "../api/client";
import { formatRelativeTime, getCourseColor } from "../utils/time";

interface NotificationsViewProps {
  notifications: AppNotification[];
  unreadCount: number;
  nowMs: number;
  onMarkRead: (id: number) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  loading: boolean;
}

type CategoryFilter = "all" | "unread" | "deadlines" | "announcements" | "materials";

function kindIcon(kind: NotificationKind) {
  switch (kind) {
    case "new_announcement":
      return <Megaphone className="h-4 w-4 text-[#255B84]" />;
    case "new_material":
      return <FolderOpen className="h-4 w-4 text-[#6E3E7B]" />;
    case "deadline_reminder":
    case "deadline_changed":
    case "new_assignment":
      return <CalendarClock className="h-4 w-4 text-[#0F6B54]" />;
    case "morning_brief":
      return <Sun className="h-4 w-4 text-[#B45309]" />;
    case "attendance_nudge":
      return <CalendarDays className="h-4 w-4 text-[#0F6B54]" />;
    default:
      return <Bell className="h-4 w-4 text-[#52625D]" />;
  }
}

function kindLabel(kind: NotificationKind): string {
  switch (kind) {
    case "new_assignment":
      return "New assignment";
    case "deadline_changed":
      return "Deadline changed";
    case "deadline_reminder":
      return "Reminder";
    case "new_announcement":
      return "Announcement";
    case "new_material":
      return "Material";
    case "morning_brief":
      return "Morning brief";
    case "attendance_nudge":
      return "Attendance nudge";
    case "sync_summary":
      return "Classroom sync";
  }
}

export function NotificationsView({
  notifications,
  unreadCount,
  nowMs,
  onMarkRead,
  onMarkAllRead,
  loading,
}: NotificationsViewProps) {
  const [filter, setFilter] = useState<CategoryFilter>("all");

  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      if (filter === "unread") return !n.is_read;
      if (filter === "deadlines") {
        return (
          n.kind === "new_assignment" ||
          n.kind === "deadline_changed" ||
          n.kind === "deadline_reminder"
        );
      }
      if (filter === "announcements") return n.kind === "new_announcement";
      if (filter === "materials") return n.kind === "new_material";
      return true;
    });
  }, [notifications, filter]);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-medium tracking-tight text-[#14211D]">
            Notifications
          </h1>
          <p className="mt-1 text-xs text-[#52625D]">
            New Classroom activity and upcoming deadline reminders
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onMarkAllRead()}
          disabled={unreadCount === 0}
          className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54] disabled:opacity-50"
        >
          <CheckCheck className="h-3.5 w-3.5" />
          <span>Mark all read</span>
        </button>
      </div>

      <div className="mt-5 flex flex-wrap gap-1.5 border-b border-[#D9E0DB] pb-4">
        {(
          [
            ["all", "All"],
            ["unread", `Unread (${unreadCount})`],
            ["deadlines", "Deadlines"],
            ["announcements", "Announcements"],
            ["materials", "Materials"],
          ] as Array<[CategoryFilter, string]>
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => setFilter(val)}
            className={`border px-3 py-1.5 text-xs font-medium ${
              filter === val
                ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                : "border-[#D9E0DB] bg-white text-[#52625D] hover:text-[#14211D]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="mt-8 border border-[#D9E0DB] bg-white p-8 text-center text-sm text-[#52625D]">
          Loading notifications…
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-8 border border-[#D9E0DB] bg-white p-8 text-center">
          <p className="text-sm font-medium text-[#14211D]">No notifications to show</p>
          <p className="mt-1 text-xs text-[#52625D]">
            When a teacher posts an assignment, announcement, or material, or a deadline nears, alerts land here.
          </p>
        </div>
      ) : (
        <ul className="mt-5 divide-y divide-[#D9E0DB] border border-[#D9E0DB] bg-white">
          {filtered.map((n) => (
            <li
              key={n.id}
              className={`flex flex-col justify-between gap-3 px-4 py-4 sm:flex-row sm:items-start ${
                n.is_read ? "bg-white" : "border-l-4 border-l-[#0F6B54] bg-[#F7F8F5]"
              }`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 shrink-0">{kindIcon(n.kind)}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#52625D]">
                    <span className="font-medium text-[#14211D]">{kindLabel(n.kind)}</span>
                    {n.course_name ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            backgroundColor: getCourseColor(n.course_color_index),
                          }}
                        />
                        <span>{n.course_name}</span>
                      </span>
                    ) : null}
                    <span className="tabular-nums">
                      {formatRelativeTime(n.created_at, nowMs)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-[#14211D]">{n.title}</p>
                  <p className="mt-0.5 text-xs text-[#52625D]">{n.body}</p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {!n.is_read ? (
                  <button
                    type="button"
                    onClick={() => void onMarkRead(n.id)}
                    className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54]"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Mark read</span>
                  </button>
                ) : null}
                {n.target_url && n.target_url.startsWith("http") ? (
                  <a
                    href={n.target_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D] hover:border-[#0F6B54]"
                  >
                    <span>Open</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
