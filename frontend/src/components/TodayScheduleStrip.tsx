import { CalendarDays, Check, Coffee, MapPin, MinusCircle, X } from "lucide-react";
import { useState } from "react";
import type {
  AttendanceStatus,
  AttendanceSummaryResponse,
  DayScheduleResponse,
  ScheduleSession,
} from "../api/client";
import { getCourseColor } from "../utils/time";

interface TodayScheduleStripProps {
  todaySchedule: DayScheduleResponse | null;
  attendanceSummary: AttendanceSummaryResponse | null;
  hasAnyTimetableSlots: boolean;
  onMarkAttendance: (
    session: ScheduleSession,
    status: AttendanceStatus | null
  ) => Promise<void>;
  onOpenScheduleTab: (subtab?: "today" | "timetable" | "holidays") => void;
}

function formatClock(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function formatReadableDate(iso: string): string {
  const parsed = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    day: "numeric",
    month: "short",
  }).format(parsed);
}

export function TodayScheduleStrip({
  todaySchedule,
  attendanceSummary,
  hasAnyTimetableSlots,
  onMarkAttendance,
  onOpenScheduleTab,
}: TodayScheduleStripProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const summaryByCourse = new Map(
    (attendanceSummary?.items || []).map((item) => [item.course_id, item])
  );

  const handleToggle = async (
    session: ScheduleSession,
    nextStatus: AttendanceStatus
  ) => {
    setBusyKey(session.session_key);
    try {
      const target =
        session.attendance_status === nextStatus ? null : nextStatus;
      await onMarkAttendance(session, target);
    } finally {
      setBusyKey(null);
    }
  };

  if (!todaySchedule) return null;

  const sessions = todaySchedule.sessions;
  const morningSessions = sessions.filter((s) => s.start_time < "13:00");
  const afternoonSessions = sessions.filter((s) => s.start_time >= "13:00");

  const renderSessionRow = (session: ScheduleSession) => {
    const courseStat = summaryByCourse.get(session.course_id)?.by_sessions;
    const isBusy = busyKey === session.session_key;

    return (
      <div
        key={session.session_key}
        className={`flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${
          session.is_holiday_skipped ? "bg-[#FFFBEB]/50 opacity-75" : "bg-white"
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="tabular-nums font-semibold text-[#14211D]">
              {formatClock(session.start_time)} – {formatClock(session.end_time)}
            </span>
            <span className="tabular-nums border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
              {session.duration_hours}h
            </span>
            <span className="border border-[#D9E0DB] bg-[#EEF1EC] px-1.5 py-0.5 text-[10px] font-medium capitalize text-[#52625D]">
              {session.class_type}
            </span>
            {session.kind === "extra" ? (
              <span className="border border-[#0F6B54]/30 bg-[#E6F2EE] px-1.5 py-0.5 text-[10px] font-medium text-[#0F6B54]">
                Extra class
              </span>
            ) : null}
            {session.room ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-[#52625D]">
                <MapPin className="h-3 w-3" />
                <span>{session.room}</span>
              </span>
            ) : null}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: getCourseColor(session.course_color_index) }}
            />
            <span className="truncate text-sm font-semibold text-[#14211D]">
              {session.course_name}
            </span>
            {courseStat && courseStat.held > 0 ? (
              <span
                className={`tabular-nums text-xs font-medium ${
                  courseStat.status === "danger"
                    ? "text-[#B91C1C]"
                    : courseStat.status === "borderline"
                      ? "text-[#B45309]"
                      : "text-[#0F6B54]"
                }`}
              >
                {courseStat.percentage}% ({courseStat.message})
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {session.is_holiday_skipped ? (
            <span className="border border-[#B45309]/30 bg-[#FFFBEB] px-2.5 py-1 text-xs font-medium text-[#B45309]">
              Holiday off
            </span>
          ) : (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleToggle(session, "present")}
                className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  session.attendance_status === "present"
                    ? "border-[#0F6B54] bg-[#0F6B54] text-white"
                    : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54]"
                }`}
              >
                <Check className="h-3 w-3" />
                <span>Present</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleToggle(session, "absent")}
                className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  session.attendance_status === "absent"
                    ? "border-[#B91C1C] bg-[#B91C1C] text-white"
                    : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#B91C1C] hover:text-[#B91C1C]"
                }`}
              >
                <X className="h-3 w-3" />
                <span>Absent</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleToggle(session, "cancelled")}
                className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  session.attendance_status === "cancelled"
                    ? "border-[#52625D] bg-[#52625D] text-white"
                    : "border-[#D9E0DB] bg-white text-[#52625D] hover:border-[#14211D] hover:text-[#14211D]"
                }`}
              >
                <MinusCircle className="h-3 w-3" />
                <span>Cancelled</span>
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="mt-5 border border-[#D9E0DB] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <CalendarDays className="h-4 w-4 text-[#0F6B54]" />
          <h2 className="text-sm font-semibold text-[#14211D]">
            Today&apos;s classes
          </h2>
          <span className="text-xs text-[#52625D]">
            {formatReadableDate(todaySchedule.date)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {attendanceSummary?.overall_by_sessions.held ? (
            <span
              className={`tabular-nums border px-2 py-0.5 text-xs font-semibold ${
                attendanceSummary.overall_by_sessions.status === "danger"
                  ? "border-[#B91C1C]/30 bg-[#FEF2F2] text-[#B91C1C]"
                  : "border-[#0F6B54]/25 bg-[#E6F2EE] text-[#0F6B54]"
              }`}
            >
              Overall {attendanceSummary.overall_by_sessions.percentage}%
            </span>
          ) : null}
          <button
            type="button"
            onClick={() =>
              onOpenScheduleTab(hasAnyTimetableSlots ? "today" : "timetable")
            }
            className="border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#0F6B54] hover:border-[#0F6B54]"
          >
            {hasAnyTimetableSlots ? "Timetable & 75% tracker" : "Set up timetable"}
          </button>
        </div>
      </div>

      {todaySchedule.holiday ? (
        <div className="border-b border-[#D9E0DB] border-l-4 border-l-[#B45309] bg-[#FFFBEB] px-4 py-2.5 text-xs text-[#14211D]">
          <span className="font-semibold text-[#B45309]">Holiday: </span>
          <span>
            {todaySchedule.holiday.name} — regular classes are marked off today.
          </span>
        </div>
      ) : null}

      {!hasAnyTimetableSlots && sessions.length === 0 ? (
        <div className="flex flex-col justify-between gap-2 px-4 py-3.5 text-xs text-[#52625D] sm:flex-row sm:items-center">
          <span>
            Add your weekly 9:00 AM – 6:00 PM timetable (with 1-hour &amp; 2-hour classes and
            holiday image import) to log attendance in one click.
          </span>
          <button
            type="button"
            onClick={() => onOpenScheduleTab("timetable")}
            className="shrink-0 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240]"
          >
            Add timetable
          </button>
        </div>
      ) : sessions.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-[#52625D]">
          <span>No classes scheduled today.</span>
          <button
            type="button"
            onClick={() => onOpenScheduleTab("today")}
            className="font-medium text-[#0F6B54] hover:underline"
          >
            Add extra class
          </button>
        </div>
      ) : (
        <div className="divide-y divide-[#D9E0DB]">
          {morningSessions.map(renderSessionRow)}
          {morningSessions.length > 0 && afternoonSessions.length > 0 ? (
            <div className="flex items-center gap-2 bg-[#F7F8F5] px-4 py-1.5 text-[11px] font-medium text-[#52625D]">
              <Coffee className="h-3.5 w-3.5 text-[#B45309]" />
              <span>1:00 PM – 2:00 PM Lunch break</span>
            </div>
          ) : null}
          {afternoonSessions.map(renderSessionRow)}
        </div>
      )}
    </section>
  );
}
