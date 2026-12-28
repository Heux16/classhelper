import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  MapPin,
  MinusCircle,
  Plus,
  Rss,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  api,
  type AcademicHoliday,
  type Assignment,
  type AttendanceStatus,
  type AttendanceSummaryResponse,
  type CalendarFeedInfo,
  type Course,
  type RangeExtraClass,
  type ScheduleRangeResponse,
  type TimetableSlot,
} from "../api/client";
import { formatCountdown, formatLocalDeadline, getCourseColor } from "../utils/time";

type CalendarMode = "month" | "week";
type ManualWorkType = "EXAM" | "QUIZ" | "LAB" | "VIVA" | "ASSIGNMENT" | "PERSONAL";

interface CalendarViewProps {
  assignments: Assignment[];
  courses: Course[];
  timetableSlots: TimetableSlot[];
  holidays: AcademicHoliday[];
  attendanceSummary: AttendanceSummaryResponse | null;
  selectedCourseId: number | null;
  currentSemester: string | null;
  semesterScope: string;
  nowMs: number;
  onUpdateAssignment: (
    assignmentId: number,
    patch: { is_done?: boolean; due_at?: string | null; has_due_time?: boolean }
  ) => Promise<void>;
  onCreateManualAssignment: (payload: {
    title: string;
    course_id?: number | null;
    work_type: ManualWorkType;
    due_at?: string | null;
    has_due_time?: boolean;
    description?: string | null;
  }) => Promise<void>;
  onDeleteManualAssignment: (assignmentId: number, title: string) => Promise<void>;
  onScheduleChanged: () => Promise<void>;
  onOpenScheduleTab: (subtab?: "today" | "timetable" | "holidays") => void;
  onOpenDeadlines: () => void;
  onToast: (toast: {
    tone: "success" | "error" | "info";
    title: string;
    body?: string;
  }) => void;
}

const WEEKDAY_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const MANUAL_WORK_TYPES: Array<{ id: ManualWorkType; label: string }> = [
  { id: "EXAM", label: "Exam" },
  { id: "QUIZ", label: "Quiz" },
  { id: "LAB", label: "Lab" },
  { id: "VIVA", label: "Viva" },
  { id: "ASSIGNMENT", label: "Assignment" },
  { id: "PERSONAL", label: "Personal" },
];

function toLocalIso(dateObj: Date): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseLocalIso(iso: string): Date {
  return new Date(`${iso}T12:00:00`);
}

function addDays(iso: string, delta: number): string {
  const d = parseLocalIso(iso);
  d.setDate(d.getDate() + delta);
  return toLocalIso(d);
}

function mondayOfWeek(iso: string): string {
  const d = parseLocalIso(iso);
  const jsDay = d.getDay(); // 0=Sun..6=Sat
  const diff = jsDay === 0 ? -6 : 1 - jsDay;
  d.setDate(d.getDate() + diff);
  return toLocalIso(d);
}

function weekdayMonZero(iso: string): number {
  const jsDay = parseLocalIso(iso).getDay();
  return jsDay === 0 ? 6 : jsDay - 1;
}

function formatClock(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function assignmentDueDateIso(a: Assignment): string | null {
  if (!a.due_at) return null;
  const parsed = new Date(a.due_at);
  if (Number.isNaN(parsed.getTime())) return null;
  return toLocalIso(parsed);
}

function assignmentDueClock(a: Assignment): string {
  if (!a.due_at || !a.has_due_time) return "All day";
  const parsed = new Date(a.due_at);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(parsed);
}

function workTypeLabel(a: Assignment): string | null {
  const upper = (a.work_type || "").toUpperCase();
  if (upper === "EXAM") return "Exam";
  if (upper === "VIVA") return "Viva";
  if (upper === "QUIZ") return "Quiz";
  if (upper === "LAB") return "Lab";
  if (upper === "PERSONAL") return "Personal";
  return null;
}

function chipColors(a: Assignment): string {
  const isDone = a.derived_status === "turned_in" || a.derived_status === "graded";
  if (isDone) {
    return "border-[#D9E0DB] bg-[#EEF1EC] text-[#52625D] line-through";
  }
  const upper = (a.work_type || "").toUpperCase();
  if (a.derived_status === "missing") {
    return "border-[#B91C1C]/35 bg-[#FEF2F2] text-[#B91C1C]";
  }
  if (upper === "EXAM" || upper === "VIVA" || a.derived_status === "due_soon") {
    return "border-[#B45309]/35 bg-[#FFFBEB] text-[#B45309]";
  }
  return "border-[#0F6B54]/30 bg-[#E6F2EE] text-[#0F6B54]";
}

interface ResolvedDayClass {
  session_key: string;
  kind: "regular" | "extra";
  timetable_slot_id: number | null;
  extra_class_id: number | null;
  course_id: number;
  course_name: string;
  course_color_index: number;
  start_time: string;
  end_time: string;
  duration_hours: 1 | 2;
  class_type: string;
  room: string | null;
  note: string | null;
  attendance_status: AttendanceStatus | null;
}

export function CalendarView({
  assignments,
  courses,
  timetableSlots,
  holidays,
  attendanceSummary,
  selectedCourseId,
  currentSemester,
  semesterScope,
  nowMs,
  onUpdateAssignment,
  onCreateManualAssignment,
  onDeleteManualAssignment,
  onScheduleChanged,
  onOpenScheduleTab,
  onOpenDeadlines,
  onToast,
}: CalendarViewProps) {
  const todayIso = toLocalIso(new Date());

  const [mode, setMode] = useState<CalendarMode>("month");
  const [cursorIso, setCursorIso] = useState<string>(todayIso);
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  const [showDeadlines, setShowDeadlines] = useState(true);
  const [showClasses, setShowClasses] = useState(true);
  const [showHolidays, setShowHolidays] = useState(true);

  const [rangeData, setRangeData] = useState<ScheduleRangeResponse | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Subscribe (.ics) panel
  const [showIcsPanel, setShowIcsPanel] = useState(false);
  const [icsInfo, setIcsInfo] = useState<CalendarFeedInfo | null>(null);
  const [icsLoading, setIcsLoading] = useState(false);
  const [copiedFeed, setCopiedFeed] = useState<"full" | "deadlines" | null>(null);

  // Quick-Add modal/panel pre-filled with selectedDate
  const [showAddTask, setShowAddTask] = useState(false);
  const [newWorkType, setNewWorkType] = useState<ManualWorkType>("EXAM");
  const [newTitle, setNewTitle] = useState("");
  const [newCourseId, setNewCourseId] = useState<string>("");
  const [newTime, setNewTime] = useState("10:00");
  const [newDescription, setNewDescription] = useState("");
  const [creatingTask, setCreatingTask] = useState(false);

  const academicCourses = useMemo(
    () => courses.filter((c) => c.source !== "manual"),
    [courses]
  );

  // Compute visible date range for Month or Week
  const { visibleDays, rangeStart, rangeEnd, headingLabel } = useMemo(() => {
    const cursor = parseLocalIso(cursorIso);
    if (mode === "week") {
      const mon = mondayOfWeek(cursorIso);
      const days = Array.from({ length: 7 }, (_, idx) => addDays(mon, idx));
      const startObj = parseLocalIso(days[0]);
      const endObj = parseLocalIso(days[6]);
      const fmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
      const yr = endObj.getFullYear();
      return {
        visibleDays: days,
        rangeStart: days[0],
        rangeEnd: days[6],
        headingLabel: `${fmt.format(startObj)} – ${fmt.format(endObj)}, ${yr}`,
      };
    }

    const firstOfMonth = new Date(cursor.getFullYear(), cursor.getMonth(), 1, 12);
    const gridStart = mondayOfWeek(toLocalIso(firstOfMonth));
    const days = Array.from({ length: 42 }, (_, idx) => addDays(gridStart, idx));
    // Trim trailing week if entirely next month
    const targetMonth = cursor.getMonth();
    const trimmed =
      parseLocalIso(days[35]).getMonth() !== targetMonth ? days.slice(0, 35) : days;
    const label = new Intl.DateTimeFormat(undefined, {
      month: "long",
      year: "numeric",
    }).format(firstOfMonth);
    return {
      visibleDays: trimmed,
      rangeStart: trimmed[0],
      rangeEnd: trimmed[trimmed.length - 1],
      headingLabel: label,
    };
  }, [cursorIso, mode]);

  const loadRange = async () => {
    try {
      const res = await api.getScheduleRange(rangeStart, rangeEnd, semesterScope);
      setRangeData(res);
    } catch {
      // Ignore transient range load failures
    }
  };

  useEffect(() => {
    void loadRange();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeStart, rangeEnd, semesterScope, timetableSlots.length, holidays.length]);

  const handleOpenIcs = async () => {
    setShowIcsPanel((prev) => !prev);
    if (!icsInfo && !icsLoading) {
      setIcsLoading(true);
      try {
        const info = await api.getCalendarFeedUrl();
        setIcsInfo(info);
      } catch (err) {
        onToast({
          tone: "error",
          title: "Could not load .ics feed link",
          body: err instanceof Error ? err.message : "Please try again.",
        });
      } finally {
        setIcsLoading(false);
      }
    }
  };

  const handleCopyUrl = async (url: string, which: "full" | "deadlines") => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedFeed(which);
      onToast({
        tone: "success",
        title: "Copied .ics subscription link",
        body: "Paste into Google Calendar (Other calendars > From URL) or Apple Calendar.",
      });
      window.setTimeout(() => setCopiedFeed(null), 2500);
    } catch {
      onToast({
        tone: "error",
        title: "Copy failed",
        body: "Select and copy the URL manually from the box.",
      });
    }
  };

  const holidayByDate = useMemo(() => {
    const map = new Map<string, AcademicHoliday>();
    for (const h of holidays) map.set(h.date, h);
    return map;
  }, [holidays]);

  const assignmentsByDate = useMemo(() => {
    const map = new Map<string, Assignment[]>();
    for (const a of assignments) {
      if (selectedCourseId !== null && a.course_id !== selectedCourseId) continue;
      const iso = assignmentDueDateIso(a);
      if (!iso) continue;
      const list = map.get(iso) || [];
      list.push(a);
      map.set(iso, list);
    }
    return map;
  }, [assignments, selectedCourseId]);

  const extrasByDate = useMemo(() => {
    const map = new Map<string, RangeExtraClass[]>();
    for (const e of rangeData?.extra_classes || []) {
      if (selectedCourseId !== null && e.course_id !== selectedCourseId) continue;
      const list = map.get(e.class_date) || [];
      list.push(e);
      map.set(e.class_date, list);
    }
    return map;
  }, [rangeData, selectedCourseId]);

  const slotsByWeekday = useMemo(() => {
    const map = new Map<number, TimetableSlot[]>();
    for (const slot of timetableSlots) {
      if (selectedCourseId !== null && slot.course_id !== selectedCourseId) continue;
      const list = map.get(slot.day_of_week) || [];
      list.push(slot);
      map.set(slot.day_of_week, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.start_time.localeCompare(b.start_time));
    }
    return map;
  }, [timetableSlots, selectedCourseId]);

  const getClassesForDate = (iso: string): ResolvedDayClass[] => {
    const holiday = holidayByDate.get(iso);
    const dow = weekdayMonZero(iso);
    const attMap = rangeData?.attendance || {};
    const list: ResolvedDayClass[] = [];

    if (!holiday && dow <= 4) {
      for (const slot of slotsByWeekday.get(dow) || []) {
        const skey = `slot:${slot.id}:${iso}`;
        list.push({
          session_key: skey,
          kind: "regular",
          timetable_slot_id: slot.id,
          extra_class_id: null,
          course_id: slot.course_id,
          course_name: slot.course_name,
          course_color_index: slot.course_color_index,
          start_time: slot.start_time,
          end_time: slot.end_time,
          duration_hours: slot.duration_hours,
          class_type: slot.class_type,
          room: slot.room,
          note: null,
          attendance_status: attMap[skey] ?? null,
        });
      }
    }

    for (const extra of extrasByDate.get(iso) || []) {
      list.push({
        session_key: extra.session_key,
        kind: "extra",
        timetable_slot_id: null,
        extra_class_id: extra.extra_class_id,
        course_id: extra.course_id,
        course_name: extra.course_name,
        course_color_index: extra.course_color_index,
        start_time: extra.start_time,
        end_time: extra.end_time,
        duration_hours: extra.duration_hours,
        class_type: extra.class_type,
        room: extra.room,
        note: extra.note,
        attendance_status: attMap[extra.session_key] ?? extra.attendance_status ?? null,
      });
    }

    list.sort((a, b) => a.start_time.localeCompare(b.start_time));
    return list;
  };

  // Detect crunch days (>=2 pending deadlines on the same upcoming day in the visible range)
  const crunchDays = useMemo(() => {
    const found: Array<{ date: string; count: number }> = [];
    for (const iso of visibleDays) {
      if (iso < todayIso) continue;
      const items = (assignmentsByDate.get(iso) || []).filter(
        (a) => a.derived_status !== "turned_in" && a.derived_status !== "graded"
      );
      if (items.length >= 2) {
        found.push({ date: iso, count: items.length });
      }
    }
    return found;
  }, [visibleDays, todayIso, assignmentsByDate]);

  const handleNavigate = (dir: -1 | 1) => {
    if (mode === "week") {
      setCursorIso((c) => addDays(c, dir * 7));
      return;
    }
    const d = parseLocalIso(cursorIso);
    d.setDate(1);
    d.setMonth(d.getMonth() + dir);
    setCursorIso(toLocalIso(d));
  };

  const handleMarkAttendance = async (
    iso: string,
    cls: ResolvedDayClass,
    nextStatus: AttendanceStatus
  ) => {
    const target = cls.attendance_status === nextStatus ? null : nextStatus;
    setBusyKey(cls.session_key);
    try {
      await api.upsertAttendance({
        class_date: iso,
        timetable_slot_id: cls.timetable_slot_id,
        extra_class_id: cls.extra_class_id,
        status: target,
      });
      await Promise.all([loadRange(), onScheduleChanged()]);
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not save attendance",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleQuickAddTask = async () => {
    const clean = newTitle.trim();
    if (!clean) return;
    setCreatingTask(true);
    try {
      const dueLocal = new Date(`${selectedDate}T${newTime || "23:59"}:00`);
      const dueIso = Number.isNaN(dueLocal.getTime()) ? null : dueLocal.toISOString();
      await onCreateManualAssignment({
        title: clean,
        course_id: newCourseId ? Number(newCourseId) : null,
        work_type: newWorkType,
        due_at: dueIso,
        has_due_time: Boolean(newTime),
        description: newDescription.trim() || null,
      });
      setNewTitle("");
      setNewDescription("");
      setShowAddTask(false);
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not add task",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setCreatingTask(false);
    }
  };

  const selectedHoliday = holidayByDate.get(selectedDate) ?? null;
  const selectedAssignments = assignmentsByDate.get(selectedDate) || [];
  const selectedClasses = getClassesForDate(selectedDate);
  const cursorMonth = parseLocalIso(cursorIso).getMonth();
  const formattedSelectedDate = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(parseLocalIso(selectedDate));

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="font-display text-3xl font-medium tracking-tight text-[#14211D]">
            Calendar
          </h1>
          {currentSemester && semesterScope === "current" ? (
            <span className="border border-[#0F6B54]/25 bg-[#E6F2EE] px-2 py-0.5 text-xs font-medium text-[#0F6B54]">
              {currentSemester}
            </span>
          ) : null}
          {attendanceSummary?.overall_by_sessions.held ? (
            <button
              type="button"
              onClick={() => onOpenScheduleTab("today")}
              className={`tabular-nums border px-2 py-0.5 text-xs font-medium ${
                attendanceSummary.overall_by_sessions.status === "danger"
                  ? "border-[#B91C1C]/30 bg-[#FEF2F2] text-[#B91C1C]"
                  : "border-[#D9E0DB] bg-white text-[#52625D] hover:border-[#0F6B54]"
              }`}
            >
              Attendance {attendanceSummary.overall_by_sessions.percentage}%
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowAddTask((prev) => !prev);
              setShowIcsPanel(false);
              if (!newCourseId && academicCourses.length > 0) {
                setNewCourseId(
                  selectedCourseId !== null
                    ? String(selectedCourseId)
                    : String(academicCourses[0].id)
                );
              }
            }}
            className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add task / exam</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowAddTask(false);
              void handleOpenIcs();
            }}
            className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54]"
          >
            <Rss className="h-3.5 w-3.5 text-[#0F6B54]" />
            <span>Subscribe (.ics)</span>
          </button>
        </div>
      </div>

      {/* Crunch-week alert banner if >= 2 deadlines land on the same upcoming day */}
      {crunchDays.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-[#B45309]/35 border-l-4 border-l-[#B45309] bg-[#FFFBEB] px-4 py-2.5 text-xs text-[#14211D]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#B45309]" />
            <span>
              <span className="font-semibold text-[#B45309]">Crunch day ahead: </span>
              {crunchDays.slice(0, 3).map((cd, idx) => (
                <button
                  key={cd.date}
                  type="button"
                  onClick={() => setSelectedDate(cd.date)}
                  className="mr-2 font-medium underline decoration-[#B45309]/60 hover:text-[#B45309]"
                >
                  {idx > 0 ? " " : ""}
                  {new Intl.DateTimeFormat(undefined, {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                  }).format(parseLocalIso(cd.date))}{" "}
                  ({cd.count} due)
                </button>
              ))}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenDeadlines}
            className="text-xs font-medium text-[#0F6B54] hover:underline"
          >
            Open full deadline list
          </button>
        </div>
      ) : null}

      {/* .ics Subscription & Download Panel */}
      {showIcsPanel ? (
        <section className="border border-[#0F6B54]/30 bg-white">
          <div className="flex items-center justify-between border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Rss className="h-4 w-4 text-[#0F6B54]" />
              <h2 className="text-sm font-semibold text-[#14211D]">
                Calendar subscription feed (.ics)
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setShowIcsPanel(false)}
              aria-label="Close .ics panel"
              className="border border-[#D9E0DB] bg-white p-1 text-[#52625D] hover:text-[#14211D]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-3 p-4 text-xs">
            <p className="text-[#52625D]">
              Subscribe in Google Calendar (Other calendars &gt; From URL), Apple Calendar, or
              Outlook to keep deadlines, exams, holidays, and classes synced automatically.
            </p>
            {icsLoading || !icsInfo ? (
              <p className="text-[#52625D]">Generating your private feed link…</p>
            ) : (
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                    Full feed (deadlines, exams, holidays &amp; weekly classes)
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={icsInfo.feed_url}
                      className="min-w-0 flex-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 font-mono text-[11px] text-[#14211D]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(icsInfo.feed_url, "full")}
                      className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 font-medium text-[#14211D] hover:border-[#0F6B54]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>{copiedFeed === "full" ? "Copied" : "Copy link"}</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                    Deadlines, exams &amp; holidays only
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={icsInfo.deadlines_only_url}
                      className="min-w-0 flex-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 font-mono text-[11px] text-[#14211D]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyUrl(icsInfo.deadlines_only_url, "deadlines")
                      }
                      className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 font-medium text-[#14211D] hover:border-[#0F6B54]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>{copiedFeed === "deadlines" ? "Copied" : "Copy link"}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <a
                    href={icsInfo.download_url}
                    download="classhelper.ics"
                    className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3.5 py-1.5 font-medium text-white hover:bg-[#0B5240]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download .ics file</span>
                  </a>
                </div>
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* Quick-Add Manual Task / Exam on Selected Date */}
      {showAddTask ? (
        <section className="border border-[#0F6B54]/35 bg-white">
          <div className="flex items-center justify-between border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-2.5">
            <h2 className="text-sm font-semibold text-[#14211D]">
              Add task / exam on {formattedSelectedDate}
            </h2>
            <button
              type="button"
              onClick={() => setShowAddTask(false)}
              className="border border-[#D9E0DB] bg-white p-1 text-[#52625D] hover:text-[#14211D]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleQuickAddTask();
            }}
            className="space-y-3 p-4"
          >
            <div className="flex flex-wrap gap-1.5">
              {MANUAL_WORK_TYPES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setNewWorkType(t.id);
                    if (t.id === "PERSONAL") setNewCourseId("");
                  }}
                  className={`border px-2.5 py-1 text-xs font-medium ${
                    newWorkType === t.id
                      ? "border-[#0F6B54] bg-[#0F6B54] text-white"
                      : "border-[#D9E0DB] bg-[#F7F8F5] text-[#14211D] hover:border-[#0F6B54]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Title (e.g. DCCN Quiz 2, OS Lab Viva)"
                className="border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] lg:col-span-2"
              />
              <select
                aria-label="Subject for calendar task"
                value={newCourseId}
                onChange={(e) => setNewCourseId(e.target.value)}
                className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
              >
                <option value="">Personal &amp; College (general)</option>
                {academicCourses.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>
              <input
                type="time"
                aria-label="Due time"
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
                className="tabular-nums border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Optional room or syllabus notes"
                className="min-w-0 flex-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D]"
              />
              <button
                type="submit"
                disabled={creatingTask || !newTitle.trim()}
                className="bg-[#0F6B54] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
              >
                {creatingTask ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Calendar Toolbar */}
      <section className="border border-[#D9E0DB] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleNavigate(-1)}
              aria-label={mode === "month" ? "Previous month" : "Previous week"}
              className="border border-[#D9E0DB] bg-white p-1.5 text-[#14211D] hover:border-[#0F6B54]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setCursorIso(todayIso);
                setSelectedDate(todayIso);
              }}
              className="border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D] hover:border-[#0F6B54]"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => handleNavigate(1)}
              aria-label={mode === "month" ? "Next month" : "Next week"}
              className="border border-[#D9E0DB] bg-white p-1.5 text-[#14211D] hover:border-[#0F6B54]"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <h2 className="ml-1 font-display text-lg font-medium text-[#14211D]">
              {headingLabel}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#52625D]">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showDeadlines}
                  onChange={(e) => setShowDeadlines(e.target.checked)}
                  className="accent-[#0F6B54]"
                />
                <span>Deadlines &amp; exams</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showClasses}
                  onChange={(e) => setShowClasses(e.target.checked)}
                  className="accent-[#0F6B54]"
                />
                <span>Classes</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showHolidays}
                  onChange={(e) => setShowHolidays(e.target.checked)}
                  className="accent-[#B45309]"
                />
                <span>Holidays</span>
              </label>
            </div>

            <div className="inline-flex border border-[#D9E0DB] bg-white p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode("month")}
                className={`px-3 py-1 font-medium ${
                  mode === "month"
                    ? "bg-[#0F6B54] text-white"
                    : "text-[#52625D] hover:text-[#14211D]"
                }`}
              >
                Month
              </button>
              <button
                type="button"
                onClick={() => setMode("week")}
                className={`px-3 py-1 font-medium ${
                  mode === "week"
                    ? "bg-[#0F6B54] text-white"
                    : "text-[#52625D] hover:text-[#14211D]"
                }`}
              >
                Week
              </button>
            </div>
          </div>
        </div>

        {/* MONTH GRID */}
        {mode === "month" ? (
          <div className="overflow-x-auto">
            <div className="min-w-[700px]">
              <div className="grid grid-cols-7 border-b border-[#D9E0DB] bg-[#F7F8F5] text-xs font-semibold text-[#52625D]">
                {WEEKDAY_HEADERS.map((wd) => (
                  <div
                    key={wd}
                    className="border-r border-[#D9E0DB] px-2.5 py-2 last:border-r-0"
                  >
                    {wd}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7">
                {visibleDays.map((iso) => {
                  const dt = parseLocalIso(iso);
                  const inCurrentMonth = dt.getMonth() === cursorMonth;
                  const isToday = iso === todayIso;
                  const isSelected = iso === selectedDate;
                  const hol = holidayByDate.get(iso);
                  const dayAssigns = showDeadlines ? assignmentsByDate.get(iso) || [] : [];
                  const dayClasses = showClasses ? getClassesForDate(iso) : [];
                  const pendingCount = dayAssigns.filter(
                    (a) =>
                      a.derived_status !== "turned_in" && a.derived_status !== "graded"
                  ).length;
                  const isCrunch = pendingCount >= 2;

                  return (
                    <button
                      key={iso}
                      type="button"
                      onClick={() => setSelectedDate(iso)}
                      className={`flex min-h-[110px] flex-col border-r border-b border-[#D9E0DB] p-2 text-left align-top transition-colors last:border-r-0 ${
                        isSelected
                          ? "bg-[#E6F2EE]/45 ring-2 ring-inset ring-[#0F6B54]"
                          : hol && showHolidays
                            ? "bg-[#FFFBEB]/55 hover:bg-[#FFFBEB]"
                            : inCurrentMonth
                              ? "bg-white hover:bg-[#F7F8F5]"
                              : "bg-[#F7F8F5]/70 text-[#52625D] hover:bg-[#EEF1EC]/60"
                      } ${isCrunch ? "border-t-2 border-t-[#B91C1C]" : ""}`}
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span
                          className={`tabular-nums inline-flex h-6 w-6 items-center justify-center text-xs font-semibold ${
                            isToday
                              ? "bg-[#0F6B54] text-white"
                              : inCurrentMonth
                                ? "text-[#14211D]"
                                : "text-[#52625D]"
                          }`}
                        >
                          {dt.getDate()}
                        </span>
                        {isCrunch ? (
                          <span className="tabular-nums bg-[#FEF2F2] px-1.5 py-0.5 text-[10px] font-semibold text-[#B91C1C]">
                            {pendingCount} due
                          </span>
                        ) : dayClasses.length > 0 ? (
                          <span className="tabular-nums text-[10px] font-medium text-[#52625D]">
                            {dayClasses.length} cls
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-1.5 w-full space-y-1">
                        {hol && showHolidays ? (
                          <div className="truncate border border-[#B45309]/30 bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-medium text-[#B45309]">
                            {hol.name}
                          </div>
                        ) : null}

                        {dayAssigns.slice(0, 2).map((a) => {
                          const wt = workTypeLabel(a);
                          return (
                            <div
                              key={a.id}
                              className={`truncate border px-1.5 py-0.5 text-[10px] font-medium ${chipColors(
                                a
                              )}`}
                            >
                              {wt ? `${wt}: ` : ""}
                              {a.title}
                            </div>
                          );
                        })}
                        {dayAssigns.length > 2 ? (
                          <div className="text-[10px] font-medium text-[#52625D]">
                            +{dayAssigns.length - 2} more due
                          </div>
                        ) : null}

                        {dayAssigns.length < 2 &&
                          dayClasses.slice(0, 2 - dayAssigns.length).map((cls) => (
                            <div
                              key={cls.session_key}
                              className="flex items-center gap-1 truncate bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] text-[#52625D]"
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{
                                  backgroundColor: getCourseColor(cls.course_color_index),
                                }}
                              />
                              <span className="tabular-nums shrink-0">
                                {cls.start_time}
                              </span>
                              <span className="truncate text-[#14211D]">
                                {cls.course_name}
                              </span>
                            </div>
                          ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          /* WEEK VIEW */
          <div className="overflow-x-auto">
            <div className="grid min-w-[780px] grid-cols-7 divide-x divide-[#D9E0DB]">
              {visibleDays.map((iso) => {
                const dt = parseLocalIso(iso);
                const isToday = iso === todayIso;
                const isSelected = iso === selectedDate;
                const hol = holidayByDate.get(iso);
                const dayAssigns = showDeadlines ? assignmentsByDate.get(iso) || [] : [];
                const dayClasses = showClasses ? getClassesForDate(iso) : [];
                const pendingCount = dayAssigns.filter(
                  (a) =>
                    a.derived_status !== "turned_in" && a.derived_status !== "graded"
                ).length;

                return (
                  <div
                    key={iso}
                    onClick={() => setSelectedDate(iso)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedDate(iso);
                      }
                    }}
                    className={`flex min-h-[340px] cursor-pointer flex-col ${
                      isSelected ? "bg-[#E6F2EE]/30" : "bg-white hover:bg-[#F7F8F5]/60"
                    }`}
                  >
                    <div
                      className={`border-b border-[#D9E0DB] px-2.5 py-2 ${
                        isToday ? "bg-[#0F6B54] text-white" : "bg-[#F7F8F5] text-[#14211D]"
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs font-semibold">
                        <span>{WEEKDAY_HEADERS[weekdayMonZero(iso)]}</span>
                        <span className="tabular-nums">{dt.getDate()}</span>
                      </div>
                      {pendingCount >= 2 ? (
                        <p
                          className={`mt-0.5 text-[10px] font-semibold ${
                            isToday ? "text-white/90" : "text-[#B91C1C]"
                          }`}
                        >
                          Crunch day ({pendingCount} due)
                        </p>
                      ) : null}
                    </div>

                    <div className="flex-1 space-y-2 p-2">
                      {hol && showHolidays ? (
                        <div className="border border-[#B45309]/35 bg-[#FFFBEB] px-2 py-1 text-[11px] font-medium text-[#B45309]">
                          <Sun className="mr-1 inline h-3 w-3" />
                          {hol.name}
                        </div>
                      ) : null}

                      {dayAssigns.length > 0 ? (
                        <div className="space-y-1.5">
                          {dayAssigns.map((a) => {
                            const wt = workTypeLabel(a);
                            return (
                              <div
                                key={a.id}
                                className={`border px-2 py-1.5 text-[11px] ${chipColors(a)}`}
                              >
                                <p className="font-semibold leading-snug">
                                  {wt ? `${wt}: ` : ""}
                                  {a.title}
                                </p>
                                <p className="mt-0.5 truncate text-[10px] opacity-85">
                                  {a.course_name} ({assignmentDueClock(a)})
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}

                      {dayClasses.length > 0 ? (
                        <div className="space-y-1.5 border-t border-[#D9E0DB] pt-2">
                          {dayClasses.map((cls) => (
                            <div
                              key={cls.session_key}
                              className="border border-[#D9E0DB] border-l-4 bg-[#F7F8F5] px-2 py-1.5 text-[11px]"
                              style={{
                                borderLeftColor: getCourseColor(cls.course_color_index),
                              }}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="tabular-nums text-[10px] font-semibold text-[#52625D]">
                                  {formatClock(cls.start_time)}
                                </span>
                                {cls.attendance_status ? (
                                  <span
                                    className={`text-[10px] font-semibold capitalize ${
                                      cls.attendance_status === "present"
                                        ? "text-[#0F6B54]"
                                        : cls.attendance_status === "absent"
                                          ? "text-[#B91C1C]"
                                          : "text-[#52625D]"
                                    }`}
                                  >
                                    {cls.attendance_status}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 font-medium leading-tight text-[#14211D]">
                                {cls.course_name}
                              </p>
                              {cls.room ? (
                                <p className="truncate text-[10px] text-[#52625D]">
                                  {cls.room}
                                </p>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : dayAssigns.length === 0 && !hol ? (
                        <p className="py-4 text-center text-[11px] text-[#52625D]">Free</p>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Selected Day Agenda Inspector */}
      <section className="border border-[#D9E0DB] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-[#0F6B54]" />
            <h2 className="text-sm font-semibold text-[#14211D]">
              {formattedSelectedDate}
            </h2>
            {selectedDate === todayIso ? (
              <span className="bg-[#0F6B54] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                Today
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => onOpenScheduleTab("timetable")}
              className="font-medium text-[#0F6B54] hover:underline"
            >
              Edit timetable
            </button>
            <button
              type="button"
              onClick={onOpenDeadlines}
              className="border border-[#D9E0DB] bg-white px-2.5 py-1 font-medium text-[#14211D] hover:border-[#0F6B54]"
            >
              All deadlines
            </button>
          </div>
        </div>

        {selectedHoliday ? (
          <div className="border-b border-[#D9E0DB] border-l-4 border-l-[#B45309] bg-[#FFFBEB] px-4 py-2.5 text-xs text-[#14211D]">
            <span className="font-semibold text-[#B45309]">Holiday: </span>
            <span>
              {selectedHoliday.name} — regular timetable slots are off today.
            </span>
          </div>
        ) : null}

        {selectedAssignments.length === 0 && selectedClasses.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-[#52625D]">
            Nothing scheduled on {formattedSelectedDate}.
            {timetableSlots.length === 0 ? (
              <button
                type="button"
                onClick={() => onOpenScheduleTab("timetable")}
                className="ml-2 font-semibold text-[#0F6B54] hover:underline"
              >
                Set up your weekly timetable
              </button>
            ) : null}
          </div>
        ) : (
          <div className="divide-y divide-[#D9E0DB]">
            {/* Deadlines & Exams on Selected Day */}
            {selectedAssignments.map((a) => {
              const isDone =
                a.derived_status === "turned_in" || a.derived_status === "graded";
              const wt = workTypeLabel(a);
              return (
                <div
                  key={`a-${a.id}`}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: getCourseColor(a.course_color_index) }}
                      />
                      <span className="font-medium text-[#52625D]">{a.course_name}</span>
                      {wt ? (
                        <span className={`border px-1.5 py-0.5 text-[10px] font-medium ${chipColors(a)}`}>
                          {wt}
                        </span>
                      ) : (
                        <span className="border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
                          Deadline
                        </span>
                      )}
                      <span className="tabular-nums text-[11px] text-[#52625D]">
                        {formatLocalDeadline(a.due_at, a.has_due_time)}
                      </span>
                      {!isDone && a.due_at ? (
                        <span className="tabular-nums text-[11px] font-semibold text-[#0F6B54]">
                          ({formatCountdown(a.due_at, nowMs)})
                        </span>
                      ) : null}
                    </div>
                    <p
                      className={`mt-1 text-sm font-semibold ${
                        isDone ? "text-[#52625D] line-through" : "text-[#14211D]"
                      }`}
                    >
                      {a.title}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onUpdateAssignment(a.id, { is_done: !isDone })}
                      className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium ${
                        isDone
                          ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                          : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#0F6B54]"
                      }`}
                    >
                      <Check className="h-3 w-3" />
                      <span>{isDone ? "Done" : "Mark done"}</span>
                    </button>
                    {a.alternate_link ? (
                      <a
                        href={a.alternate_link}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1 text-xs font-medium text-[#14211D] hover:border-[#0F6B54]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Open</span>
                      </a>
                    ) : null}
                    {a.source === "manual" ? (
                      <button
                        type="button"
                        onClick={() => void onDeleteManualAssignment(a.id, a.title)}
                        aria-label={`Delete ${a.title}`}
                        className="border border-[#D9E0DB] p-1 text-[#52625D] hover:border-[#B91C1C] hover:text-[#B91C1C]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}

            {/* Classes on Selected Day */}
            {selectedClasses.map((cls) => {
              const isBusy = busyKey === cls.session_key;
              return (
                <div
                  key={cls.session_key}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="tabular-nums font-semibold text-[#14211D]">
                        {formatClock(cls.start_time)} – {formatClock(cls.end_time)}
                      </span>
                      <span className="border border-[#D9E0DB] bg-[#EEF1EC] px-1.5 py-0.5 text-[10px] font-medium capitalize text-[#52625D]">
                        {cls.class_type} ({cls.duration_hours}h)
                      </span>
                      {cls.kind === "extra" ? (
                        <span className="border border-[#0F6B54]/30 bg-[#E6F2EE] px-1.5 py-0.5 text-[10px] font-medium text-[#0F6B54]">
                          Extra class
                        </span>
                      ) : null}
                      {cls.room ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#52625D]">
                          <MapPin className="h-3 w-3" />
                          <span>{cls.room}</span>
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: getCourseColor(cls.course_color_index) }}
                      />
                      <span className="text-sm font-semibold text-[#14211D]">
                        {cls.course_name}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleMarkAttendance(selectedDate, cls, "present")}
                      className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                        cls.attendance_status === "present"
                          ? "border-[#0F6B54] bg-[#0F6B54] text-white"
                          : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#0F6B54]"
                      }`}
                    >
                      <Check className="h-3 w-3" />
                      <span>Present</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleMarkAttendance(selectedDate, cls, "absent")}
                      className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                        cls.attendance_status === "absent"
                          ? "border-[#B91C1C] bg-[#B91C1C] text-white"
                          : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#B91C1C]"
                      }`}
                    >
                      <X className="h-3 w-3" />
                      <span>Absent</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void handleMarkAttendance(selectedDate, cls, "cancelled")
                      }
                      className={`inline-flex items-center gap-1 border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                        cls.attendance_status === "cancelled"
                          ? "border-[#52625D] bg-[#52625D] text-white"
                          : "border-[#D9E0DB] bg-white text-[#52625D] hover:border-[#14211D]"
                      }`}
                    >
                      <MinusCircle className="h-3 w-3" />
                      <span>Cancelled</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
