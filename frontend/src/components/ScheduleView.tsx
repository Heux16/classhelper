import {
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Coffee,
  ImageUp,
  MapPin,
  MinusCircle,
  Plus,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import {
  api,
  type AcademicHoliday,
  type AttendanceStatus,
  type AttendanceSummaryResponse,
  type ClassType,
  type Course,
  type DayScheduleResponse,
  type ScheduleSession,
  type TimetableSlot,
} from "../api/client";
import { getCourseColor } from "../utils/time";

export type ScheduleSubTab = "today" | "timetable" | "holidays";

interface ScheduleViewProps {
  courses: Course[];
  semesterScope: string;
  currentSemester: string | null;
  initialSubTab?: ScheduleSubTab;
  timetableSlots: TimetableSlot[];
  attendanceSummary: AttendanceSummaryResponse | null;
  holidays: AcademicHoliday[];
  onScheduleChanged: () => Promise<void>;
  onToast: (toast: {
    tone: "success" | "error" | "info";
    title: string;
    body?: string;
  }) => void;
}

const WEEKDAYS = [
  { id: 0, short: "Mon", label: "Monday" },
  { id: 1, short: "Tue", label: "Tuesday" },
  { id: 2, short: "Wed", label: "Wednesday" },
  { id: 3, short: "Thu", label: "Thursday" },
  { id: 4, short: "Fri", label: "Friday" },
];

const HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17];
const START_HOUR_OPTIONS = [
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
];
const EXTRA_START_OPTIONS = [
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
  "18:00",
  "19:00",
];

function getLocalIsoDate(dateObj = new Date()): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const dt = new Date(`${iso}T12:00:00`);
  dt.setDate(dt.getDate() + deltaDays);
  return getLocalIsoDate(dt);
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

function formatLongDate(iso: string): string {
  const dt = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(dt);
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function ScheduleView({
  courses: rawCourses,
  semesterScope,
  currentSemester,
  initialSubTab = "today",
  timetableSlots,
  attendanceSummary,
  holidays,
  onScheduleChanged,
  onToast,
}: ScheduleViewProps) {
  const courses = useMemo(
    () => rawCourses.filter((c) => c.source !== "manual"),
    [rawCourses]
  );
  const [subTab, setSubTab] = useState<ScheduleSubTab>(initialSubTab);
  const [selectedDate, setSelectedDate] = useState<string>(() => getLocalIsoDate());
  const [daySchedule, setDaySchedule] = useState<DayScheduleResponse | null>(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Extra class form state
  const [showExtraForm, setShowExtraForm] = useState(false);
  const [extraCourseId, setExtraCourseId] = useState<number>(courses[0]?.id ?? 0);
  const [extraStartTime, setExtraStartTime] = useState("16:00");
  const [extraDuration, setExtraDuration] = useState<1 | 2>(1);
  const [extraType, setExtraType] = useState<ClassType>("lecture");
  const [extraRoom, setExtraRoom] = useState("");
  const [extraNote, setExtraNote] = useState("");
  const [savingExtra, setSavingExtra] = useState(false);

  // Quick mark-day-holiday state
  const [showDayHolidayForm, setShowDayHolidayForm] = useState(false);
  const [dayHolidayName, setDayHolidayName] = useState("");
  const [savingDayHoliday, setSavingDayHoliday] = useState(false);

  // Weekly timetable form state
  const [slotDay, setSlotDay] = useState<number>(0);
  const [slotStart, setSlotStart] = useState<string>("09:00");
  const [slotDuration, setSlotDuration] = useState<1 | 2>(1);
  const [slotCourseId, setSlotCourseId] = useState<number>(courses[0]?.id ?? 0);
  const [slotType, setSlotType] = useState<ClassType>("lecture");
  const [slotRoom, setSlotRoom] = useState("");
  const [slotError, setSlotError] = useState<string | null>(null);
  const [savingSlot, setSavingSlot] = useState(false);

  // Holidays tab state
  const [manualHolidayName, setManualHolidayName] = useState("");
  const [manualStartDate, setManualStartDate] = useState<string>(() => getLocalIsoDate());
  const [manualEndDate, setManualEndDate] = useState<string>("");
  const [savingManualHoliday, setSavingManualHoliday] = useState(false);
  const [extractYear, setExtractYear] = useState<number>(() => new Date().getFullYear());
  const [extractingImage, setExtractingImage] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractedDraft, setExtractedDraft] = useState<
    Array<{ date: string; name: string }>
  >([]);
  const [savingBulkHolidays, setSavingBulkHolidays] = useState(false);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (courses.length > 0) {
      if (!courses.some((c) => c.id === slotCourseId)) {
        setSlotCourseId(courses[0].id);
        setSlotRoom(courses[0].room || "");
      }
      if (!courses.some((c) => c.id === extraCourseId)) {
        setExtraCourseId(courses[0].id);
        setExtraRoom(courses[0].room || "");
      }
    }
  }, [courses, slotCourseId, extraCourseId]);

  const loadSelectedDay = async (targetDate = selectedDate) => {
    setDayLoading(true);
    try {
      const data = await api.getDaySchedule(targetDate, semesterScope);
      setDaySchedule(data);
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not load daily schedule",
        body: err instanceof Error ? err.message : "Request failed.",
      });
    } finally {
      setDayLoading(false);
    }
  };

  useEffect(() => {
    void loadSelectedDay(selectedDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, semesterScope, timetableSlots.length, holidays.length]);

  const handleMarkAttendance = async (
    session: ScheduleSession,
    nextStatus: AttendanceStatus
  ) => {
    const target = session.attendance_status === nextStatus ? null : nextStatus;
    setBusyKey(session.session_key);
    try {
      await api.upsertAttendance({
        class_date: selectedDate,
        timetable_slot_id: session.timetable_slot_id,
        extra_class_id: session.extra_class_id,
        status: target,
      });
      await Promise.all([loadSelectedDay(selectedDate), onScheduleChanged()]);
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

  const handleAddExtraClass = async () => {
    if (!extraCourseId) return;
    setSavingExtra(true);
    try {
      await api.createExtraClass({
        course_id: extraCourseId,
        class_date: selectedDate,
        start_time: extraStartTime,
        duration_hours: extraDuration,
        class_type: extraType,
        room: extraRoom.trim() || null,
        note: extraNote.trim() || null,
      });
      setShowExtraForm(false);
      setExtraNote("");
      await Promise.all([loadSelectedDay(selectedDate), onScheduleChanged()]);
      onToast({
        tone: "success",
        title: "Added extra class",
        body: `Scheduled on ${formatLongDate(selectedDate)}.`,
      });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not add extra class",
        body: err instanceof Error ? err.message : "Check the time and course.",
      });
    } finally {
      setSavingExtra(false);
    }
  };

  const handleDeleteExtraClass = async (extraId: number) => {
    try {
      await api.deleteExtraClass(extraId);
      await Promise.all([loadSelectedDay(selectedDate), onScheduleChanged()]);
      onToast({ tone: "success", title: "Removed extra class" });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not remove extra class",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    }
  };

  const handleMarkDayAsHoliday = async () => {
    const clean = dayHolidayName.trim();
    if (!clean) return;
    setSavingDayHoliday(true);
    try {
      await api.createHoliday({
        start_date: selectedDate,
        name: clean,
        source: "manual",
      });
      setShowDayHolidayForm(false);
      setDayHolidayName("");
      await Promise.all([loadSelectedDay(selectedDate), onScheduleChanged()]);
      onToast({
        tone: "success",
        title: `Marked ${selectedDate} as holiday`,
        body: clean,
      });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not mark holiday",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setSavingDayHoliday(false);
    }
  };

  const handleRemoveHoliday = async (holidayId: number) => {
    try {
      await api.deleteHoliday(holidayId);
      await Promise.all([loadSelectedDay(selectedDate), onScheduleChanged()]);
      onToast({ tone: "success", title: "Removed holiday" });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not remove holiday",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    }
  };

  const handleCreateTimetableSlot = async () => {
    if (!slotCourseId) {
      setSlotError("Select a subject from your active semester.");
      return;
    }
    setSavingSlot(true);
    setSlotError(null);
    try {
      await api.createTimetableSlot({
        course_id: slotCourseId,
        day_of_week: slotDay,
        start_time: slotStart,
        duration_hours: slotDuration,
        class_type: slotType,
        room: slotRoom.trim() || null,
      });
      await Promise.all([onScheduleChanged(), loadSelectedDay(selectedDate)]);
      onToast({
        tone: "success",
        title: "Added to weekly timetable",
      });
    } catch (err) {
      setSlotError(err instanceof Error ? err.message : "Could not add slot.");
    } finally {
      setSavingSlot(false);
    }
  };

  const handleDeleteSlot = async (slotId: number) => {
    try {
      await api.deleteTimetableSlot(slotId);
      await Promise.all([onScheduleChanged(), loadSelectedDay(selectedDate)]);
      onToast({ tone: "success", title: "Removed timetable slot" });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not remove slot",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    }
  };

  const handleHolidayFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExtractingImage(true);
    setExtractError(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const resultStr = typeof reader.result === "string" ? reader.result : "";
        const res = await api.extractHolidaysFromImage({
          image_base64: resultStr,
          mime_type: file.type || "image/png",
          default_year: extractYear,
          auto_save: false,
        });
        setExtractedDraft(res.extracted);
        if (res.extracted.length === 0) {
          setExtractError(
            "No holiday dates were detected in that image. Try a clearer image or add holidays manually below."
          );
        } else {
          onToast({
            tone: "success",
            title: `Extracted ${res.extracted.length} holiday${res.extracted.length === 1 ? "" : "s"}`,
            body: "Review the list below and click Save holidays to mark them on your schedule.",
          });
        }
      } catch (err) {
        setExtractError(
          err instanceof Error ? err.message : "Could not extract holidays from image."
        );
      } finally {
        setExtractingImage(false);
        e.target.value = "";
      }
    };
    reader.onerror = () => {
      setExtractError("Failed to read the selected file.");
      setExtractingImage(false);
    };
    reader.readAsDataURL(file);
  };

  const handleSaveExtractedHolidays = async () => {
    const valid = extractedDraft.filter(
      (item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && item.name.trim().length > 0
    );
    if (valid.length === 0) return;
    setSavingBulkHolidays(true);
    try {
      const res = await api.bulkSaveHolidays(
        valid.map((item) => ({
          date: item.date,
          name: item.name.trim(),
          source: "image",
        }))
      );
      setExtractedDraft([]);
      await Promise.all([onScheduleChanged(), loadSelectedDay(selectedDate)]);
      onToast({
        tone: "success",
        title: `Saved ${res.saved} holiday${res.saved === 1 ? "" : "s"}`,
        body: "Those dates are now automatically marked as holidays in your schedule.",
      });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not save holidays",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setSavingBulkHolidays(false);
    }
  };

  const handleAddManualHoliday = async () => {
    if (!manualHolidayName.trim() || !manualStartDate) return;
    setSavingManualHoliday(true);
    try {
      const res = await api.createHoliday({
        start_date: manualStartDate,
        end_date: manualEndDate || null,
        name: manualHolidayName.trim(),
        source: "manual",
      });
      setManualHolidayName("");
      setManualEndDate("");
      await Promise.all([onScheduleChanged(), loadSelectedDay(selectedDate)]);
      onToast({
        tone: "success",
        title: `Added ${res.items.length} holiday day${res.items.length === 1 ? "" : "s"}`,
      });
    } catch (err) {
      onToast({
        tone: "error",
        title: "Could not add holiday",
        body: err instanceof Error ? err.message : "Please check the dates.",
      });
    } finally {
      setSavingManualHoliday(false);
    }
  };

  // Precompute grid lookup for Weekly Timetable (Mon-Sat, 9 AM - 6 PM)
  const { slotAtCell, coveredCells } = useMemo(() => {
    const startMap = new Map<string, TimetableSlot>();
    const covered = new Set<string>();
    for (const slot of timetableSlots) {
      const startHour = Number(slot.start_time.split(":")[0]);
      if (Number.isNaN(startHour)) continue;
      startMap.set(`${slot.day_of_week}-${startHour}`, slot);
      if (slot.duration_hours === 2) {
        covered.add(`${slot.day_of_week}-${startHour + 1}`);
      }
    }
    return { slotAtCell: startMap, coveredCells: covered };
  }, [timetableSlots]);

  // Build daily timeline items including free gaps and 1-2 PM lunch break
  const dailyTimeline = useMemo(() => {
    const sessions = daySchedule?.sessions || [];
    const items: Array<
      | { kind: "session"; session: ScheduleSession }
      | { kind: "lunch" }
      | { kind: "gap"; start: string; end: string }
    > = [];

    const morning = sessions.filter((s) => toMinutes(s.start_time) < 13 * 60);
    const afternoon = sessions.filter((s) => toMinutes(s.start_time) >= 13 * 60);

    const pushWithGaps = (list: ScheduleSession[]) => {
      for (let i = 0; i < list.length; i++) {
        if (i > 0) {
          const prevEnd = list[i - 1].end_time;
          const curStart = list[i].start_time;
          if (toMinutes(curStart) - toMinutes(prevEnd) >= 30) {
            items.push({ kind: "gap", start: prevEnd, end: curStart });
          }
        }
        items.push({ kind: "session", session: list[i] });
      }
    };

    pushWithGaps(morning);
    items.push({ kind: "lunch" });
    pushWithGaps(afternoon);
    return items;
  }, [daySchedule]);

  const overallMetric = attendanceSummary?.overall_by_sessions;

  const isToday = selectedDate === getLocalIsoDate();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="font-display text-3xl font-medium tracking-tight text-[#14211D]">
            Schedule &amp; attendance
          </h1>
          {currentSemester && semesterScope === "current" ? (
            <span className="border border-[#0F6B54]/25 bg-[#E6F2EE] px-2 py-0.5 text-xs font-medium text-[#0F6B54]">
              {currentSemester}
            </span>
          ) : null}
        </div>

        <div className="inline-flex border border-[#D9E0DB] bg-white p-0.5 text-xs">
          {(
            [
              ["today", "Today & 75% tracker"],
              ["timetable", "Weekly timetable"],
              ["holidays", `Holidays (${holidays.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 font-medium transition-colors ${
                subTab === id
                  ? "bg-[#0F6B54] text-white"
                  : "text-[#52625D] hover:text-[#14211D]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* SUB-TAB 1: TODAY & 75% ATTENDANCE */}
      {subTab === "today" ? (
        <div className="space-y-6">
          {/* Date control + quick actions */}
          <section className="border border-[#D9E0DB] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => shiftIsoDate(d, -1))}
                  aria-label="Previous day"
                  className="border border-[#D9E0DB] bg-white p-1.5 text-[#14211D] hover:border-[#0F6B54]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <input
                  type="date"
                  aria-label="Select schedule date"
                  value={selectedDate}
                  onChange={(e) => {
                    if (e.target.value) setSelectedDate(e.target.value);
                  }}
                  className="tabular-nums border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D]"
                />
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => shiftIsoDate(d, 1))}
                  aria-label="Next day"
                  className="border border-[#D9E0DB] bg-white p-1.5 text-[#14211D] hover:border-[#0F6B54]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                {!isToday ? (
                  <button
                    type="button"
                    onClick={() => setSelectedDate(getLocalIsoDate())}
                    className="border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#0F6B54] hover:border-[#0F6B54]"
                  >
                    Jump to today
                  </button>
                ) : null}
                <span className="ml-1 text-xs font-medium text-[#52625D]">
                  {formatLongDate(selectedDate)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={courses.length === 0}
                  onClick={() => {
                    setShowExtraForm((prev) => !prev);
                    setShowDayHolidayForm(false);
                  }}
                  className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
                >
                  <CalendarPlus className="h-3.5 w-3.5 text-[#0F6B54]" />
                  <span>Add extra class</span>
                </button>
                {daySchedule?.holiday ? (
                  <button
                    type="button"
                    onClick={() => void handleRemoveHoliday(daySchedule.holiday!.id)}
                    className="inline-flex items-center gap-1.5 border border-[#B45309]/40 bg-[#FFFBEB] px-3 py-1.5 text-xs font-medium text-[#B45309] hover:border-[#B91C1C] hover:text-[#B91C1C]"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Unmark holiday</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setShowDayHolidayForm((prev) => !prev);
                      setShowExtraForm(false);
                    }}
                    className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#B45309]"
                  >
                    <Sun className="h-3.5 w-3.5 text-[#B45309]" />
                    <span>Mark as holiday</span>
                  </button>
                )}
              </div>
            </div>

            {/* Inline Extra Class Form */}
            {showExtraForm ? (
              <div className="border-b border-[#D9E0DB] bg-[#F7F8F5] px-4 py-4">
                <p className="text-xs font-semibold text-[#14211D]">
                  Add one-off extra class on {formatLongDate(selectedDate)}
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                      Subject
                    </label>
                    <select
                      value={extraCourseId}
                      onChange={(e) => {
                        const cid = Number(e.target.value);
                        setExtraCourseId(cid);
                        const found = courses.find((c) => c.id === cid);
                        if (found?.room) setExtraRoom(found.room);
                      }}
                      className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                    >
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                      Start time
                    </label>
                    <select
                      value={extraStartTime}
                      onChange={(e) => setExtraStartTime(e.target.value)}
                      className="tabular-nums w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                    >
                      {EXTRA_START_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {formatClock(t)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                      Duration
                    </label>
                    <select
                      value={extraDuration}
                      onChange={(e) => setExtraDuration(Number(e.target.value) as 1 | 2)}
                      className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                    >
                      <option value={1}>1 hour</option>
                      <option value={2}>2 hours</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                      Type
                    </label>
                    <select
                      value={extraType}
                      onChange={(e) => setExtraType(e.target.value as ClassType)}
                      className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                    >
                      <option value="lecture">Lecture</option>
                      <option value="lab">Lab</option>
                      <option value="tutorial">Tutorial</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                      Room (optional)
                    </label>
                    <input
                      type="text"
                      value={extraRoom}
                      onChange={(e) => setExtraRoom(e.target.value)}
                      placeholder="e.g. Room 204"
                      className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                    />
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={extraNote}
                    onChange={(e) => setExtraNote(e.target.value)}
                    placeholder="Optional note (e.g. Makeup lab or revision class)"
                    className="min-w-0 flex-1 border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowExtraForm(false)}
                      className="border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs text-[#52625D]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingExtra}
                      onClick={() => void handleAddExtraClass()}
                      className="bg-[#0F6B54] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                    >
                      {savingExtra ? "Saving…" : "Save extra class"}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Inline Quick Holiday Form */}
            {showDayHolidayForm ? (
              <div className="flex flex-wrap items-center gap-2 border-b border-[#D9E0DB] bg-[#FFFBEB] px-4 py-3">
                <input
                  type="text"
                  value={dayHolidayName}
                  onChange={(e) => setDayHolidayName(e.target.value)}
                  placeholder="Holiday reason (e.g. Institute Day, Local Holiday)"
                  className="min-w-0 flex-1 border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                />
                <button
                  type="button"
                  disabled={savingDayHoliday || !dayHolidayName.trim()}
                  onClick={() => void handleMarkDayAsHoliday()}
                  className="bg-[#B45309] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#92400E] disabled:opacity-50"
                >
                  Save holiday
                </button>
                <button
                  type="button"
                  onClick={() => setShowDayHolidayForm(false)}
                  className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#52625D]"
                >
                  Cancel
                </button>
              </div>
            ) : null}

            {/* Holiday banner */}
            {daySchedule?.holiday ? (
              <div className="border-b border-[#D9E0DB] border-l-4 border-l-[#B45309] bg-[#FFFBEB] px-4 py-3 text-xs text-[#14211D]">
                <span className="font-semibold text-[#B45309]">Holiday: </span>
                <span>
                  {daySchedule.holiday.name} — regular timetable slots on this day are
                  automatically skipped and do not count against your 75% attendance.
                </span>
              </div>
            ) : null}

            {/* Daily Class List */}
            {dayLoading && !daySchedule ? (
              <div className="px-4 py-8 text-center text-xs text-[#52625D]">
                Loading schedule…
              </div>
            ) : (daySchedule?.sessions.length ?? 0) === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-sm font-medium text-[#14211D]">
                  No classes scheduled on {formatLongDate(selectedDate)}
                </p>
                <p className="mt-1 text-xs text-[#52625D]">
                  {timetableSlots.length === 0
                    ? "Start by adding your Monday–Friday timetable (9:00 AM – 6:00 PM)."
                    : "Enjoy the free day, or add a one-off extra class above."}
                </p>
                {timetableSlots.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => setSubTab("timetable")}
                    className="mt-3 bg-[#0F6B54] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0B5240]"
                  >
                    Build weekly timetable
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="divide-y divide-[#D9E0DB]">
                {dailyTimeline.map((entry, idx) => {
                  if (entry.kind === "lunch") {
                    return (
                      <div
                        key="lunch"
                        className="flex items-center justify-between bg-[#F7F8F5] px-4 py-2 text-xs text-[#52625D]"
                      >
                        <span className="inline-flex items-center gap-2 font-medium">
                          <Coffee className="h-3.5 w-3.5 text-[#B45309]" />
                          <span>1:00 PM – 2:00 PM Lunch break</span>
                        </span>
                        <span className="text-[11px]">No classes</span>
                      </div>
                    );
                  }
                  if (entry.kind === "gap") {
                    return (
                      <div
                        key={`gap-${idx}`}
                        className="bg-[#F7F8F5]/60 px-4 py-1.5 text-[11px] text-[#52625D]"
                      >
                        Free gap: {formatClock(entry.start)} – {formatClock(entry.end)}
                      </div>
                    );
                  }

                  const s = entry.session;
                  const isBusy = busyKey === s.session_key;
                  return (
                    <div
                      key={s.session_key}
                      className={`flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between ${
                        s.is_holiday_skipped ? "bg-[#FFFBEB]/40 opacity-75" : "bg-white"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="tabular-nums font-semibold text-[#14211D]">
                            {formatClock(s.start_time)} – {formatClock(s.end_time)}
                          </span>
                          <span className="tabular-nums border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
                            {s.duration_hours}h
                          </span>
                          <span className="border border-[#D9E0DB] bg-[#EEF1EC] px-1.5 py-0.5 text-[10px] font-medium capitalize text-[#52625D]">
                            {s.class_type}
                          </span>
                          {s.kind === "extra" ? (
                            <span className="border border-[#0F6B54]/30 bg-[#E6F2EE] px-1.5 py-0.5 text-[10px] font-medium text-[#0F6B54]">
                              Extra class
                            </span>
                          ) : null}
                          {s.room ? (
                            <span className="inline-flex items-center gap-1 text-[#52625D]">
                              <MapPin className="h-3 w-3" />
                              <span>{s.room}</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-1 flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: getCourseColor(s.course_color_index) }}
                          />
                          <p className="truncate text-sm font-semibold text-[#14211D]">
                            {s.course_name}
                          </p>
                        </div>

                        {s.note ? (
                          <p className="mt-0.5 text-xs text-[#52625D]">{s.note}</p>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {s.is_holiday_skipped ? (
                          <span className="border border-[#B45309]/30 bg-[#FFFBEB] px-2.5 py-1 text-xs font-medium text-[#B45309]">
                            Holiday off
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleMarkAttendance(s, "present")}
                              className={`inline-flex items-center gap-1 border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                                s.attendance_status === "present"
                                  ? "border-[#0F6B54] bg-[#0F6B54] text-white"
                                  : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54]"
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>Present</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleMarkAttendance(s, "absent")}
                              className={`inline-flex items-center gap-1 border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                                s.attendance_status === "absent"
                                  ? "border-[#B91C1C] bg-[#B91C1C] text-white"
                                  : "border-[#D9E0DB] bg-white text-[#14211D] hover:border-[#B91C1C] hover:text-[#B91C1C]"
                              }`}
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>Absent</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleMarkAttendance(s, "cancelled")}
                              className={`inline-flex items-center gap-1 border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                                s.attendance_status === "cancelled"
                                  ? "border-[#52625D] bg-[#52625D] text-white"
                                  : "border-[#D9E0DB] bg-white text-[#52625D] hover:border-[#14211D] hover:text-[#14211D]"
                              }`}
                            >
                              <MinusCircle className="h-3.5 w-3.5" />
                              <span>Cancelled</span>
                            </button>
                          </>
                        )}

                        {s.kind === "extra" && s.extra_class_id ? (
                          <button
                            type="button"
                            onClick={() => void handleDeleteExtraClass(s.extra_class_id!)}
                            aria-label="Delete extra class"
                            className="border border-[#D9E0DB] bg-white p-1.5 text-[#52625D] hover:border-[#B91C1C] hover:text-[#B91C1C]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 75% Attendance Ledger */}
          <section className="border border-[#D9E0DB] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold text-[#14211D]">
                  75% attendance tracker
                </h2>
                <p className="mt-0.5 text-xs text-[#52625D]">
                  {overallMetric && overallMetric.held > 0
                    ? `Overall across semester: ${overallMetric.percentage}% (${overallMetric.attended}/${overallMetric.held} classes) — ${overallMetric.message}`
                    : "Mark classes Present, Absent, or Cancelled above to calculate your 75% cushion."}
                </p>
              </div>
              <span className="text-[11px] font-medium text-[#52625D]">
                1h and 2h classes each count as 1 attendance
              </span>
            </div>

            {!attendanceSummary || attendanceSummary.items.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-[#52625D]">
                No active subjects in the selected semester.
              </div>
            ) : (
              <div className="divide-y divide-[#D9E0DB]">
                {attendanceSummary.items.map((item) => {
                  const metric = item.by_sessions;
                  const pctWidth =
                    metric.percentage !== null
                      ? Math.min(100, Math.max(0, metric.percentage))
                      : 0;
                  const barColor =
                    metric.status === "danger"
                      ? "bg-[#B91C1C]"
                      : metric.status === "borderline"
                        ? "bg-[#B45309]"
                        : "bg-[#0F6B54]";

                  return (
                    <div
                      key={item.course_id}
                      className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: getCourseColor(item.course_color_index),
                            }}
                          />
                          <span className="truncate text-sm font-semibold text-[#14211D]">
                            {item.course_name}
                          </span>
                        </div>

                        <div className="mt-2 flex items-center gap-3">
                          <div className="relative h-2 w-full max-w-xs bg-[#EEF1EC]">
                            <div
                              className={`h-full transition-all ${barColor}`}
                              style={{ width: `${pctWidth}%` }}
                            />
                            <div
                              title="75% minimum threshold"
                              className="absolute inset-y-0 left-3/4 w-0.5 bg-[#14211D]/60"
                            />
                          </div>
                          <span className="tabular-nums shrink-0 text-xs text-[#52625D]">
                            {metric.attended}/{metric.held} classes
                            {metric.cancelled > 0
                              ? ` (${metric.cancelled} cancelled)`
                              : ""}
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-start sm:items-end">
                        <span
                          className={`tabular-nums text-base font-semibold ${
                            metric.status === "danger"
                              ? "text-[#B91C1C]"
                              : metric.status === "borderline"
                                ? "text-[#B45309]"
                                : metric.status === "safe"
                                  ? "text-[#0F6B54]"
                                  : "text-[#52625D]"
                          }`}
                        >
                          {metric.percentage !== null ? `${metric.percentage}%` : "—"}
                        </span>
                        <span
                          className={`text-xs font-medium ${
                            metric.status === "danger"
                              ? "text-[#B91C1C]"
                              : metric.status === "borderline"
                                ? "text-[#B45309]"
                                : "text-[#52625D]"
                          }`}
                        >
                          {metric.message}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* SUB-TAB 2: WEEKLY TIMETABLE (9 AM - 6 PM, 1-2 PM LUNCH) */}
      {subTab === "timetable" ? (
        <div className="space-y-6">
          {/* Add Slot Form */}
          <section className="border border-[#D9E0DB] bg-white">
            <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#14211D]">
                Add a weekly class (9:00 AM – 6:00 PM)
              </h2>
              <p className="mt-0.5 text-xs text-[#52625D]">
                Choose 1-hour or 2-hour duration. 1:00 PM – 2:00 PM is reserved for lunch break
                and empty slots are allowed anytime.
              </p>
            </div>

            <div className="p-4">
              {courses.length === 0 ? (
                <p className="text-xs text-[#52625D]">
                  No active courses in this semester scope. Sync Classroom or add a Gmail
                  subject first.
                </p>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                    <div className="lg:col-span-2">
                      <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                        Subject
                      </label>
                      <select
                        value={slotCourseId}
                        onChange={(e) => {
                          const cid = Number(e.target.value);
                          setSlotCourseId(cid);
                          const found = courses.find((c) => c.id === cid);
                          setSlotRoom(found?.room || "");
                        }}
                        className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                      >
                        {courses.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                        Day
                      </label>
                      <select
                        value={slotDay}
                        onChange={(e) => setSlotDay(Number(e.target.value))}
                        className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                      >
                        {WEEKDAYS.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                        Start time
                      </label>
                      <select
                        value={slotStart}
                        onChange={(e) => setSlotStart(e.target.value)}
                        className="tabular-nums w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                      >
                        {START_HOUR_OPTIONS.map((t) => (
                          <option key={t} value={t}>
                            {formatClock(t)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                        Duration
                      </label>
                      <select
                        value={slotDuration}
                        onChange={(e) => setSlotDuration(Number(e.target.value) as 1 | 2)}
                        className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                      >
                        <option value={1}>1 hour</option>
                        <option value={2}>2 hours</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                        Class type
                      </label>
                      <select
                        value={slotType}
                        onChange={(e) => setSlotType(e.target.value as ClassType)}
                        className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                      >
                        <option value="lecture">Lecture</option>
                        <option value="lab">Lab</option>
                        <option value="tutorial">Tutorial</option>
                      </select>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <input
                      type="text"
                      value={slotRoom}
                      onChange={(e) => setSlotRoom(e.target.value)}
                      placeholder="Room or lab name (e.g. Room 104, CC Lab)"
                      className="min-w-0 flex-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D]"
                    />
                    <button
                      type="button"
                      disabled={savingSlot}
                      onClick={() => void handleCreateTimetableSlot()}
                      className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{savingSlot ? "Adding…" : "Add to timetable"}</span>
                    </button>
                  </div>

                  {slotError ? (
                    <p className="mt-2.5 border-l-4 border-l-[#B91C1C] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                      {slotError}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </section>

          {/* Visual 9 AM - 6 PM Weekly Grid */}
          <section className="overflow-x-auto border border-[#D9E0DB] bg-white">
            <table className="w-full min-w-[640px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#D9E0DB] bg-[#EEF1EC] text-left">
                  <th className="w-28 border-r border-[#D9E0DB] px-3 py-2.5 font-semibold text-[#52625D]">
                    Time
                  </th>
                  {WEEKDAYS.map((day) => (
                    <th
                      key={day.id}
                      className="border-r border-[#D9E0DB] px-3 py-2.5 font-semibold text-[#14211D] last:border-r-0"
                    >
                      {day.short}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {HOURS.map((hour) => {
                  const startLabel = `${String(hour).padStart(2, "0")}:00`;
                  const endLabel = `${String(hour + 1).padStart(2, "0")}:00`;

                  if (hour === 13) {
                    return (
                      <tr
                        key={hour}
                        className="border-b border-[#D9E0DB] bg-[#FFFBEB]/80"
                      >
                        <td className="tabular-nums border-r border-[#D9E0DB] px-3 py-2 font-medium text-[#B45309]">
                          1:00 – 2:00 PM
                        </td>
                        <td
                          colSpan={WEEKDAYS.length}
                          className="px-3 py-2 text-center font-medium text-[#B45309]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Coffee className="h-3.5 w-3.5" />
                            <span>Lunch break (1:00 PM – 2:00 PM)</span>
                          </span>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={hour} className="border-b border-[#D9E0DB] last:border-b-0">
                      <td className="tabular-nums border-r border-[#D9E0DB] bg-[#F7F8F5] px-3 py-3 align-top font-medium text-[#52625D]">
                        {formatClock(startLabel)}
                        <div className="text-[10px] font-normal">
                          to {formatClock(endLabel)}
                        </div>
                      </td>
                      {WEEKDAYS.map((day) => {
                        const key = `${day.id}-${hour}`;
                        if (coveredCells.has(key)) {
                          return null;
                        }
                        const slot = slotAtCell.get(key);
                        if (slot) {
                          return (
                            <td
                              key={key}
                              rowSpan={slot.duration_hours}
                              className="border-r border-[#D9E0DB] p-1.5 align-top last:border-r-0"
                            >
                              <div
                                className="flex h-full flex-col justify-between border border-[#D9E0DB] border-l-4 bg-[#F7F8F5] p-2"
                                style={{
                                  borderLeftColor: getCourseColor(
                                    slot.course_color_index
                                  ),
                                }}
                              >
                                <div>
                                  <div className="flex items-start justify-between gap-1">
                                    <p className="font-semibold leading-snug text-[#14211D]">
                                      {slot.course_name}
                                    </p>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteSlot(slot.id)}
                                      aria-label={`Remove ${slot.course_name}`}
                                      className="shrink-0 p-0.5 text-[#52625D] hover:text-[#B91C1C]"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-[#52625D]">
                                    <span className="capitalize">{slot.class_type}</span>
                                    <span>({slot.duration_hours}h)</span>
                                  </div>
                                </div>
                                {slot.room ? (
                                  <p className="mt-1.5 truncate text-[10px] text-[#52625D]">
                                    {slot.room}
                                  </p>
                                ) : null}
                              </div>
                            </td>
                          );
                        }

                        return (
                          <td
                            key={key}
                            className="border-r border-[#D9E0DB] p-1.5 align-middle text-center last:border-r-0"
                          >
                            <button
                              type="button"
                              title={`Add class on ${day.label} at ${formatClock(startLabel)}`}
                              onClick={() => {
                                setSlotDay(day.id);
                                setSlotStart(startLabel);
                                setSlotError(null);
                              }}
                              className="inline-flex h-8 w-full items-center justify-center border border-dashed border-transparent text-[#52625D]/40 transition-colors hover:border-[#0F6B54]/40 hover:bg-[#E6F2EE]/40 hover:text-[#0F6B54]"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>
      ) : null}

      {/* SUB-TAB 3: HOLIDAYS (IMAGE OCR + MANUAL) */}
      {subTab === "holidays" ? (
        <div className="space-y-6">
          {/* Upload Holiday List Image */}
          <section className="border border-[#D9E0DB] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
              <div className="flex items-center gap-2">
                <ImageUp className="h-4 w-4 text-[#0F6B54]" />
                <h2 className="text-sm font-semibold text-[#14211D]">
                  Import holidays from an image or PDF
                </h2>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs text-[#52625D]">
                <Sparkles className="h-3.5 w-3.5 text-[#0F6B54]" />
                <span>Extracts dates automatically with Gemini Vision</span>
              </span>
            </div>

            <div className="space-y-4 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                    Default year (if missing on sheet)
                  </label>
                  <input
                    type="number"
                    min={2020}
                    max={2100}
                    value={extractYear}
                    onChange={(e) => setExtractYear(Number(e.target.value) || 2026)}
                    className="tabular-nums w-28 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D]"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                    Holiday list image (PNG, JPG, WebP, or PDF)
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 bg-[#0F6B54] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240]">
                    <ImageUp className="h-3.5 w-3.5" />
                    <span>
                      {extractingImage
                        ? "Reading holiday list…"
                        : "Upload holiday list image"}
                    </span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                      disabled={extractingImage}
                      onChange={handleHolidayFileUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {extractError ? (
                <p className="border-l-4 border-l-[#B91C1C] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                  {extractError}
                </p>
              ) : null}

              {extractedDraft.length > 0 ? (
                <div className="border border-[#0F6B54]/30 bg-[#F7F8F5]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D9E0DB] px-3.5 py-2.5">
                    <span className="text-xs font-semibold text-[#14211D]">
                      Review extracted holidays ({extractedDraft.length})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setExtractedDraft([])}
                        className="border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs text-[#52625D]"
                      >
                        Discard
                      </button>
                      <button
                        type="button"
                        disabled={savingBulkHolidays}
                        onClick={() => void handleSaveExtractedHolidays()}
                        className="bg-[#0F6B54] px-3 py-1 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                      >
                        {savingBulkHolidays
                          ? "Saving…"
                          : `Save ${extractedDraft.length} holidays`}
                      </button>
                    </div>
                  </div>
                  <div className="max-h-72 divide-y divide-[#D9E0DB] overflow-y-auto bg-white">
                    {extractedDraft.map((item, index) => (
                      <div
                        key={`${item.date}-${index}`}
                        className="flex flex-wrap items-center gap-2 px-3 py-2"
                      >
                        <input
                          type="date"
                          value={item.date}
                          onChange={(e) => {
                            const val = e.target.value;
                            setExtractedDraft((prev) =>
                              prev.map((row, idx) =>
                                idx === index ? { ...row, date: val } : row
                              )
                            );
                          }}
                          className="tabular-nums border border-[#D9E0DB] bg-[#F7F8F5] px-2 py-1 text-xs text-[#14211D]"
                        />
                        <input
                          type="text"
                          value={item.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            setExtractedDraft((prev) =>
                              prev.map((row, idx) =>
                                idx === index ? { ...row, name: val } : row
                              )
                            );
                          }}
                          className="min-w-0 flex-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2 py-1 text-xs text-[#14211D]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setExtractedDraft((prev) =>
                              prev.filter((_, idx) => idx !== index)
                            )
                          }
                          aria-label="Remove extracted row"
                          className="border border-[#D9E0DB] p-1 text-[#52625D] hover:text-[#B91C1C]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          {/* Manual Holiday Form */}
          <section className="border border-[#D9E0DB] bg-white">
            <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#14211D]">
                Add a holiday manually
              </h2>
            </div>
            <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  Holiday name
                </label>
                <input
                  type="text"
                  value={manualHolidayName}
                  onChange={(e) => setManualHolidayName(e.target.value)}
                  placeholder="e.g. Diwali Break"
                  className="w-full border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  Start date
                </label>
                <input
                  type="date"
                  value={manualStartDate}
                  onChange={(e) => setManualStartDate(e.target.value)}
                  className="tabular-nums w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  End date (optional range)
                </label>
                <input
                  type="date"
                  value={manualEndDate}
                  onChange={(e) => setManualEndDate(e.target.value)}
                  className="tabular-nums w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={savingManualHoliday || !manualHolidayName.trim()}
                  onClick={() => void handleAddManualHoliday()}
                  className="inline-flex w-full items-center justify-center gap-1.5 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{savingManualHoliday ? "Saving…" : "Add holiday"}</span>
                </button>
              </div>
            </div>
          </section>

          {/* Saved Holidays List */}
          <section className="border border-[#D9E0DB] bg-white">
            <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#14211D]">
                Saved holidays ({holidays.length})
              </h2>
            </div>
            {holidays.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-[#52625D]">
                No holidays added yet. Upload your college holiday list image above or add
                individual dates manually.
              </div>
            ) : (
              <ul className="divide-y divide-[#D9E0DB]">
                {holidays.map((h) => (
                  <li
                    key={h.id}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2.5">
                      <CalendarDays className="h-3.5 w-3.5 text-[#B45309]" />
                      <span className="tabular-nums font-semibold text-[#14211D]">
                        {formatLongDate(h.date)}
                      </span>
                      <span className="text-[#14211D]">{h.name}</span>
                      <span className="border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] text-[#52625D]">
                        {h.source === "image" ? "Extracted from image" : "Manual"}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRemoveHoliday(h.id)}
                      aria-label={`Delete holiday ${h.name}`}
                      className="border border-[#D9E0DB] p-1 text-[#52625D] hover:border-[#B91C1C] hover:text-[#B91C1C]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
