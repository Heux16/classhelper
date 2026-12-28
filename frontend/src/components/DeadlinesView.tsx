import {
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Megaphone,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import type {
  Assignment,
  AttendanceStatus,
  AttendanceSummaryResponse,
  Course,
  DayScheduleResponse,
  ScheduleSession,
} from "../api/client";
import {
  formatCountdown,
  formatLocalDeadline,
  getCourseColor,
} from "../utils/time";
import { AttachmentList } from "./AttachmentList";
import { TodayScheduleStrip } from "./TodayScheduleStrip";

interface DeadlinesViewProps {
  assignments: Assignment[];
  courses: Course[];
  totalCoursesCount: number;
  currentSemester: string | null;
  semesterScope: string;
  onOpenOrganizer: () => void;
  selectedCourseId: number | null;
  onSelectCourse: (courseId: number | null) => void;
  onUpdateAssignment: (
    assignmentId: number,
    patch: { is_done?: boolean; due_at?: string | null; has_due_time?: boolean }
  ) => Promise<void>;
  onReclassifyAssignment: (
    assignmentId: number,
    target: "material" | "announcement"
  ) => Promise<void>;
  onCreateManualAssignment: (payload: {
    title: string;
    course_id?: number | null;
    work_type: "EXAM" | "QUIZ" | "LAB" | "VIVA" | "PERSONAL" | "ASSIGNMENT";
    due_at?: string | null;
    has_due_time?: boolean;
    description?: string | null;
  }) => Promise<void>;
  onDeleteManualAssignment: (assignmentId: number, title: string) => Promise<void>;
  todaySchedule: DayScheduleResponse | null;
  attendanceSummary: AttendanceSummaryResponse | null;
  hasAnyTimetableSlots: boolean;
  onMarkTodayAttendance: (
    session: ScheduleSession,
    status: AttendanceStatus | null
  ) => Promise<void>;
  onOpenScheduleTab: (subtab?: "today" | "timetable" | "holidays") => void;
  nowMs: number;
  loading: boolean;
}

type StatusFilter = "all" | "active" | "missing" | "upcoming" | "turned_in";
type ManualWorkType = "EXAM" | "QUIZ" | "LAB" | "VIVA" | "ASSIGNMENT" | "PERSONAL";

const MANUAL_WORK_TYPES: Array<{ id: ManualWorkType; label: string }> = [
  { id: "EXAM", label: "Exam" },
  { id: "QUIZ", label: "Quiz" },
  { id: "LAB", label: "Lab" },
  { id: "VIVA", label: "Viva" },
  { id: "ASSIGNMENT", label: "Assignment" },
  { id: "PERSONAL", label: "Personal" },
];

function getManualTypeBadge(
  workType: string,
  source?: Assignment["source"]
): { label: string; className: string } | null {
  const upper = (workType || "").toUpperCase();
  if (source !== "manual" && !["EXAM", "QUIZ", "LAB", "VIVA", "PERSONAL"].includes(upper)) {
    return null;
  }
  switch (upper) {
    case "EXAM":
      return {
        label: "Exam",
        className: "border-[#B45309]/35 bg-[#FFFBEB] text-[#B45309]",
      };
    case "VIVA":
      return {
        label: "Viva",
        className: "border-[#B45309]/35 bg-[#FFFBEB] text-[#B45309]",
      };
    case "QUIZ":
      return {
        label: "Quiz",
        className: "border-[#0F6B54]/30 bg-[#E6F2EE] text-[#0F6B54]",
      };
    case "LAB":
      return {
        label: "Lab",
        className: "border-[#0F6B54]/30 bg-[#E6F2EE] text-[#0F6B54]",
      };
    case "PERSONAL":
      return {
        label: "Personal",
        className: "border-[#D9E0DB] bg-[#EEF1EC] text-[#52625D]",
      };
    default:
      return {
        label: "Manual",
        className: "border-[#D9E0DB] bg-[#F7F8F5] text-[#52625D]",
      };
  }
}

function toLocalDateTimeInput(dueIso: string | null): string {
  if (!dueIso) return "";
  const d = new Date(dueIso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function statusLabel(assignment: Assignment): string {
  switch (assignment.derived_status) {
    case "missing":
      return "Missing";
    case "due_soon":
      return "Due soon";
    case "upcoming":
      return "Upcoming";
    case "no_due_date":
      return "No due date";
    case "graded":
      return assignment.assigned_grade !== null && assignment.max_points !== null
        ? `Graded ${assignment.assigned_grade}/${assignment.max_points}`
        : "Graded";
    case "turned_in":
      if (assignment.manual_done && assignment.source === "classroom") {
        return "Marked done";
      }
      return assignment.late ? "Turned in late" : "Turned in";
  }
}

function statusColors(derived: Assignment["derived_status"]): string {
  switch (derived) {
    case "missing":
      return "bg-[#FEF2F2] text-[#B91C1C] border-[#B91C1C]/25";
    case "due_soon":
      return "bg-[#FFFBEB] text-[#B45309] border-[#B45309]/25";
    case "upcoming":
      return "bg-[#E6F2EE] text-[#0F6B54] border-[#0F6B54]/25";
    case "turned_in":
    case "graded":
      return "bg-[#EEF1EC] text-[#52625D] border-[#D9E0DB]";
    default:
      return "bg-[#F7F8F5] text-[#52625D] border-[#D9E0DB]";
  }
}

function borderAccent(derived: Assignment["derived_status"]): string {
  switch (derived) {
    case "missing":
      return "border-l-[#B91C1C]";
    case "due_soon":
      return "border-l-[#B45309]";
    case "upcoming":
      return "border-l-[#0F6B54]";
    default:
      return "border-l-[#D9E0DB]";
  }
}

export function DeadlinesView({
  assignments,
  courses,
  totalCoursesCount,
  currentSemester,
  semesterScope,
  onOpenOrganizer,
  selectedCourseId,
  onSelectCourse,
  onUpdateAssignment,
  onReclassifyAssignment,
  onCreateManualAssignment,
  onDeleteManualAssignment,
  todaySchedule,
  attendanceSummary,
  hasAnyTimetableSlots,
  onMarkTodayAttendance,
  onOpenScheduleTab,
  nowMs,
  loading,
}: DeadlinesViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<number | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [editingDue, setEditingDue] = useState(false);
  const [dueDraft, setDueDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Quick-Add Manual Task / Exam form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newWorkType, setNewWorkType] = useState<ManualWorkType>("EXAM");
  const [newTitle, setNewTitle] = useState("");
  const [newCourseId, setNewCourseId] = useState<string>("");
  const [newDueLocal, setNewDueLocal] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [creatingTask, setCreatingTask] = useState(false);

  const academicCourses = useMemo(
    () => courses.filter((c) => c.source !== "manual"),
    [courses]
  );

  const openAddForm = () => {
    setShowAddForm((prev) => {
      const next = !prev;
      if (next) {
        setAddError(null);
        if (selectedCourseId !== null) {
          setNewCourseId(String(selectedCourseId));
        } else if (academicCourses.length > 0 && !newCourseId) {
          setNewCourseId(String(academicCourses[0].id));
        }
      }
      return next;
    });
  };

  const handleCreateManualTask = async () => {
    const cleanTitle = newTitle.trim();
    if (!cleanTitle) {
      setAddError("Enter a title for the task, exam, lab, or viva.");
      return;
    }
    setCreatingTask(true);
    setAddError(null);
    try {
      let dueIso: string | null = null;
      if (newDueLocal.trim()) {
        const parsed = new Date(newDueLocal);
        if (Number.isNaN(parsed.getTime())) {
          setAddError("Enter a valid deadline date and time.");
          setCreatingTask(false);
          return;
        }
        dueIso = parsed.toISOString();
      }
      await onCreateManualAssignment({
        title: cleanTitle,
        course_id:
          newWorkType === "PERSONAL" && !newCourseId
            ? null
            : newCourseId
              ? Number(newCourseId)
              : null,
        work_type: newWorkType,
        due_at: dueIso,
        has_due_time: Boolean(dueIso),
        description: newDescription.trim() || null,
      });
      setNewTitle("");
      setNewDueLocal("");
      setNewDescription("");
      setShowAddForm(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not add task.");
    } finally {
      setCreatingTask(false);
    }
  };

  const selectedAssignment = useMemo(
    () =>
      selectedAssignmentId === null
        ? null
        : assignments.find((a) => a.id === selectedAssignmentId) ?? null,
    [assignments, selectedAssignmentId]
  );

  const openDetailDrawer = (item: Assignment) => {
    setSelectedAssignmentId(item.id);
    setEditingDue(false);
    setDueDraft(toLocalDateTimeInput(item.due_at));
  };

  const semesterBadge = useMemo(() => {
    if (semesterScope === "current") {
      return currentSemester ? currentSemester : null;
    }
    if (semesterScope === "all") return "All semesters";
    if (semesterScope === "uncategorized") return "Uncategorized";
    return semesterScope;
  }, [semesterScope, currentSemester]);

  const courseFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assignments.filter((a) => {
      if (selectedCourseId !== null && a.course_id !== selectedCourseId) return false;
      if (q) {
        const hay = `${a.title} ${a.description || ""} ${a.course_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assignments, selectedCourseId, search]);

  const counts = useMemo(() => {
    let missing = 0;
    let dueSoon = 0;
    let upcoming = 0;
    let turnedIn = 0;
    for (const a of courseFiltered) {
      if (a.derived_status === "missing") missing += 1;
      else if (a.derived_status === "due_soon") dueSoon += 1;
      else if (a.derived_status === "upcoming") upcoming += 1;
      else if (a.derived_status === "turned_in" || a.derived_status === "graded") turnedIn += 1;
    }
    return { missing, dueSoon, upcoming, turnedIn };
  }, [courseFiltered]);

  const spotlight = useMemo(() => {
    const pendingWithDue = courseFiltered.filter(
      (a) =>
        a.due_at !== null &&
        a.derived_status !== "turned_in" &&
        a.derived_status !== "graded"
    );
    const futureOnly = pendingWithDue.filter((a) => Date.parse(a.due_at!) >= nowMs);
    if (futureOnly.length > 0) return futureOnly[0];
    if (pendingWithDue.length > 0) return pendingWithDue[0];
    return null;
  }, [courseFiltered, nowMs]);

  const visibleList = useMemo(() => {
    return courseFiltered.filter((a) => {
      if (statusFilter === "active") {
        return a.derived_status !== "turned_in" && a.derived_status !== "graded";
      }
      if (statusFilter === "missing") return a.derived_status === "missing";
      if (statusFilter === "upcoming") {
        return a.derived_status === "due_soon" || a.derived_status === "upcoming";
      }
      if (statusFilter === "turned_in") {
        return a.derived_status === "turned_in" || a.derived_status === "graded";
      }
      return true;
    });
  }, [courseFiltered, statusFilter]);

  const groups = useMemo(() => {
    const missing = visibleList.filter((a) => a.derived_status === "missing");
    const dueSoon = visibleList.filter((a) => a.derived_status === "due_soon");
    const upcoming = visibleList.filter((a) => a.derived_status === "upcoming");
    const noDue = visibleList.filter((a) => a.derived_status === "no_due_date");
    const completed = visibleList.filter(
      (a) => a.derived_status === "turned_in" || a.derived_status === "graded"
    );
    return { missing, dueSoon, upcoming, noDue, completed };
  }, [visibleList]);

  const handleToggleDone = async (item: Assignment, nextDone: boolean) => {
    setSavingEdit(true);
    try {
      await onUpdateAssignment(item.id, { is_done: nextDone });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveDeadline = async (item: Assignment) => {
    setSavingEdit(true);
    try {
      if (!dueDraft.trim()) {
        await onUpdateAssignment(item.id, { due_at: null, has_due_time: false });
      } else {
        const localDate = new Date(dueDraft);
        if (!Number.isNaN(localDate.getTime())) {
          await onUpdateAssignment(item.id, {
            due_at: localDate.toISOString(),
            has_due_time: true,
          });
        }
      }
      setEditingDue(false);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleClearDeadline = async (item: Assignment) => {
    setSavingEdit(true);
    try {
      await onUpdateAssignment(item.id, { due_at: null, has_due_time: false });
      setDueDraft("");
      setEditingDue(false);
    } finally {
      setSavingEdit(false);
    }
  };

  const renderGroup = (title: string, items: Assignment[]) => {
    if (!items.length) return null;
    return (
      <section className="mt-6">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#14211D]">{title}</h2>
          <span className="tabular-nums text-xs text-[#52625D]">{items.length}</span>
        </div>
        <div className="divide-y divide-[#D9E0DB] border border-[#D9E0DB] bg-white">
          {items.map((item) => {
            const isCompleted =
              item.derived_status === "turned_in" || item.derived_status === "graded";
            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => openDetailDrawer(item)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openDetailDrawer(item);
                  }
                }}
                className={`flex cursor-pointer flex-col gap-2 border-l-4 ${borderAccent(
                  item.derived_status
                )} px-4 py-3.5 text-left transition-colors hover:bg-[#F7F8F5] sm:flex-row sm:items-center sm:justify-between`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: getCourseColor(item.course_color_index) }}
                    />
                    <span className="truncate text-xs font-medium text-[#52625D]">
                      {item.course_name}
                    </span>
                    {item.source === "gmail" ? (
                      <span className="border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
                        Gmail
                      </span>
                    ) : null}
                    {(() => {
                      const badge = getManualTypeBadge(item.work_type, item.source);
                      return badge ? (
                        <span
                          className={`border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      ) : null;
                    })()}
                  </div>
                  <p className="mt-1 truncate text-sm font-semibold text-[#14211D]">
                    {item.title}
                  </p>
                  <p className="mt-0.5 text-xs text-[#52625D]">
                    {formatLocalDeadline(item.due_at, item.has_due_time)}
                    {item.user_edited_due ? " (edited)" : ""}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
                  {!isCompleted ? (
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleDone(item, true);
                      }}
                      title="Mark as done"
                      className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54] disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Mark done</span>
                    </button>
                  ) : null}

                  <div className="flex flex-col items-start sm:items-end">
                    <span
                      className={`border px-2 py-0.5 text-xs font-medium ${statusColors(
                        item.derived_status
                      )}`}
                    >
                      {statusLabel(item)}
                    </span>
                    {item.due_at && !isCompleted ? (
                      <span
                        className={`tabular-nums mt-1 text-xs font-semibold ${
                          item.derived_status === "missing"
                            ? "text-[#B91C1C]"
                            : item.derived_status === "due_soon"
                              ? "text-[#B45309]"
                              : "text-[#14211D]"
                        }`}
                      >
                        {formatCountdown(item.due_at, nowMs)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="font-display text-3xl font-medium tracking-tight text-[#14211D]">
            Deadlines
          </h1>
          {semesterBadge ? (
            <span className="border border-[#0F6B54]/25 bg-[#E6F2EE] px-2 py-0.5 text-xs font-medium text-[#0F6B54]">
              {semesterBadge}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="tabular-nums flex flex-wrap gap-3 text-xs text-[#52625D]">
            <span>Overdue {counts.missing}</span>
            <span>Due within 24h {counts.dueSoon}</span>
            <span>Upcoming {counts.upcoming}</span>
            <span>Turned in {counts.turnedIn}</span>
          </div>
          <button
            type="button"
            onClick={openAddForm}
            className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add task / exam</span>
          </button>
        </div>
      </div>

      {showAddForm ? (
        <section className="mt-4 border border-[#0F6B54]/35 bg-white">
          <div className="flex items-center justify-between border-b border-[#D9E0DB] bg-[#EEF1EC] px-4 py-2.5">
            <h2 className="text-sm font-semibold text-[#14211D]">
              Quick-add manual task, exam, lab, or viva
            </h2>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              aria-label="Close add task form"
              className="border border-[#D9E0DB] bg-white p-1 text-[#52625D] hover:text-[#14211D]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreateManualTask();
            }}
            className="space-y-3 p-4"
          >
            <div>
              <span className="mb-1.5 block text-[11px] font-medium text-[#52625D]">
                Category
              </span>
              <div className="flex flex-wrap gap-1.5">
                {MANUAL_WORK_TYPES.map((t) => {
                  const active = newWorkType === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setNewWorkType(t.id);
                        if (t.id === "PERSONAL") {
                          setNewCourseId("");
                        } else if (!newCourseId && academicCourses.length > 0) {
                          setNewCourseId(String(academicCourses[0].id));
                        }
                      }}
                      className={`border px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? "border-[#0F6B54] bg-[#0F6B54] text-white"
                          : "border-[#D9E0DB] bg-[#F7F8F5] text-[#14211D] hover:border-[#0F6B54]"
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="lg:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  Title
                </label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. DCCN Lab Viva, Mid-Sem Exam, Submit fee receipt"
                  className="w-full border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] placeholder:text-[#52625D]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  Subject
                </label>
                <select
                  aria-label="Task subject"
                  value={newCourseId}
                  onChange={(e) => setNewCourseId(e.target.value)}
                  className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                >
                  <option value="">Personal &amp; College (general)</option>
                  {academicCourses.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  Date &amp; time (optional)
                </label>
                <input
                  type="datetime-local"
                  value={newDueLocal}
                  onChange={(e) => setNewDueLocal(e.target.value)}
                  className="tabular-nums w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <label className="mb-1 block text-[11px] font-medium text-[#52625D]">
                  Notes, room, or syllabus (optional)
                </label>
                <input
                  type="text"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="e.g. Room 204, covers Unit 1–3, bring printed lab manual"
                  className="w-full border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] placeholder:text-[#52625D]"
                />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs text-[#52625D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingTask}
                  className="bg-[#0F6B54] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                >
                  {creatingTask ? "Adding…" : "Save to Deadlines"}
                </button>
              </div>
            </div>

            {addError ? (
              <p className="border-l-4 border-l-[#B91C1C] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                {addError}
              </p>
            ) : null}
          </form>
        </section>
      ) : null}

      {totalCoursesCount > 0 && currentSemester === null && !bannerDismissed ? (
        <div className="mt-4 flex flex-col justify-between gap-3 border border-[#D9E0DB] border-l-4 border-l-[#0F6B54] bg-white px-4 py-3 sm:flex-row sm:items-center">
          <p className="text-xs text-[#52625D]">
            Have subjects from multiple semesters? Tag them by semester and pick your current
            semester so only active coursework shows here.
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenOrganizer}
              className="bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240]"
            >
              Set current semester
            </button>
            <button
              type="button"
              onClick={() => setBannerDismissed(true)}
              aria-label="Dismiss semester prompt"
              className="border border-[#D9E0DB] p-1 text-[#52625D] hover:text-[#14211D]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : null}

      <TodayScheduleStrip
        todaySchedule={todaySchedule}
        attendanceSummary={attendanceSummary}
        hasAnyTimetableSlots={hasAnyTimetableSlots}
        onMarkAttendance={onMarkTodayAttendance}
        onOpenScheduleTab={onOpenScheduleTab}
      />

      {/* Single memorable focal spotlight */}
      <section className="mt-5 border border-[#0F6B54]/30 border-l-4 border-l-[#0F6B54] bg-white px-5 py-5">
        {spotlight ? (
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#0F6B54]">
                <span>Next deadline</span>
                <span className="text-[#52625D]">in {spotlight.course_name}</span>
                {spotlight.source === "gmail" ? (
                  <span className="border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
                    Gmail
                  </span>
                ) : null}
                {(() => {
                  const badge = getManualTypeBadge(spotlight.work_type, spotlight.source);
                  return badge ? (
                    <span
                      className={`border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  ) : null;
                })()}
              </div>
              <h2 className="mt-1 font-display text-2xl font-medium text-[#14211D]">
                {spotlight.title}
              </h2>
              <p className="mt-1 text-sm text-[#52625D]">
                Due {formatLocalDeadline(spotlight.due_at, spotlight.has_due_time)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
              <div
                className={`tabular-nums text-2xl font-semibold ${
                  spotlight.derived_status === "missing"
                    ? "text-[#B91C1C]"
                    : "text-[#0F6B54]"
                }`}
              >
                {formatCountdown(spotlight.due_at, nowMs)}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => void handleToggleDone(spotlight, true)}
                  className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54] disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Mark as done</span>
                </button>
                <button
                  type="button"
                  onClick={() => openDetailDrawer(spotlight)}
                  className="border border-[#D9E0DB] bg-[#F7F8F5] px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54]"
                >
                  View details
                </button>
                {spotlight.alternate_link ? (
                  <a
                    href={spotlight.alternate_link}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240]"
                  >
                    <span>
                      {spotlight.source === "gmail" ? "Open in Gmail" : "Open in Classroom"}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 py-1">
            <CheckCircle2 className="h-5 w-5 text-[#0F6B54]" />
            <div>
              <p className="text-sm font-semibold text-[#14211D]">
                No pending deadlines with due dates
              </p>
              <p className="text-xs text-[#52625D]">
                New assignments from your connected courses and faculty emails will appear here automatically.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Filter toolbar */}
      <div className="mt-5 flex flex-col gap-3 border-b border-[#D9E0DB] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", "All"],
              ["active", "Pending"],
              ["missing", "Overdue"],
              ["upcoming", "Upcoming"],
              ["turned_in", "Turned in"],
            ] as Array<[StatusFilter, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setStatusFilter(value)}
              className={`border px-3 py-1.5 text-xs font-medium transition-colors ${
                statusFilter === value
                  ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                  : "border-[#D9E0DB] bg-white text-[#52625D] hover:text-[#14211D]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by course"
            value={selectedCourseId ?? ""}
            onChange={(e) =>
              onSelectCourse(e.target.value ? Number(e.target.value) : null)
            }
            className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
          >
            <option value="">All courses</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#52625D]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search assignments"
              className="w-48 border border-[#D9E0DB] bg-white py-1.5 pr-3 pl-8 text-xs text-[#14211D] placeholder:text-[#52625D]"
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="mt-8 border border-[#D9E0DB] bg-white p-8 text-center text-sm text-[#52625D]">
          Loading assignments…
        </div>
      ) : visibleList.length === 0 ? (
        <div className="mt-8 border border-[#D9E0DB] bg-white p-8 text-center">
          <p className="text-sm font-medium text-[#14211D]">
            No assignments match the current filters
          </p>
          <p className="mt-1 text-xs text-[#52625D]">
            Clear your search or switch to All courses to inspect everything synced.
          </p>
        </div>
      ) : (
        <>
          {renderGroup("Overdue and missing", groups.missing)}
          {renderGroup("Due within 24 hours", groups.dueSoon)}
          {renderGroup("Upcoming", groups.upcoming)}
          {renderGroup("No due date", groups.noDue)}

          {groups.completed.length > 0 ? (
            <section className="mt-6">
              {statusFilter === "turned_in" ? (
                renderGroup("Turned in and graded", groups.completed)
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setShowCompleted((prev) => !prev)}
                    className="flex w-full items-center justify-between border border-[#D9E0DB] bg-[#EEF1EC] px-4 py-2.5 text-left text-xs font-semibold text-[#14211D]"
                  >
                    <span className="flex items-center gap-2">
                      {showCompleted ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                      <span>Turned in and graded</span>
                    </span>
                    <span className="tabular-nums text-[#52625D]">
                      {groups.completed.length}
                    </span>
                  </button>
                  {showCompleted ? (
                    <div className="divide-y divide-[#D9E0DB] border border-t-0 border-[#D9E0DB] bg-white">
                      {groups.completed.map((item) => (
                        <div
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => openDetailDrawer(item)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openDetailDrawer(item);
                            }
                          }}
                          className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 text-left hover:bg-[#F7F8F5]"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs text-[#52625D]">
                              {item.course_name}
                            </p>
                            <p className="truncate text-sm font-medium text-[#14211D]">
                              {item.title}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {item.manual_done ? (
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleDone(item, false);
                                }}
                                className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2 py-0.5 text-xs text-[#52625D] hover:text-[#14211D]"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>Mark pending</span>
                              </button>
                            ) : null}
                            <span
                              className={`border px-2 py-0.5 text-xs font-medium ${statusColors(
                                item.derived_status
                              )}`}
                            >
                              {statusLabel(item)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </section>
          ) : null}
        </>
      )}

      {/* Right-side Assignment Detail Drawer */}
      {selectedAssignment ? (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-[#14211D]/30"
          onClick={() => setSelectedAssignmentId(null)}
        >
          <aside
            role="dialog"
            aria-label={selectedAssignment.title}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-lg flex-col justify-between overflow-y-auto border-l border-[#D9E0DB] bg-white p-6 shadow-lg"
          >
            <div>
              <div className="flex items-start justify-between gap-4 border-b border-[#D9E0DB] pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#52625D]">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: getCourseColor(
                          selectedAssignment.course_color_index
                        ),
                      }}
                    />
                    <span>{selectedAssignment.course_name}</span>
                    {selectedAssignment.source === "gmail" ? (
                      <span className="border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
                        Gmail
                      </span>
                    ) : null}
                    {(() => {
                      const badge = getManualTypeBadge(
                        selectedAssignment.work_type,
                        selectedAssignment.source
                      );
                      return badge ? (
                        <span
                          className={`border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      ) : null;
                    })()}
                  </div>
                  <h2 className="mt-1.5 font-display text-2xl font-medium text-[#14211D]">
                    {selectedAssignment.title}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedAssignmentId(null)}
                  aria-label="Close details"
                  className="border border-[#D9E0DB] p-1.5 text-[#52625D] hover:text-[#14211D]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                {selectedAssignment.derived_status !== "turned_in" &&
                selectedAssignment.derived_status !== "graded" ? (
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => void handleToggleDone(selectedAssignment, true)}
                    className="inline-flex items-center gap-1.5 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Mark as done</span>
                  </button>
                ) : selectedAssignment.manual_done ? (
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => void handleToggleDone(selectedAssignment, false)}
                    className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Mark as pending</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={() => {
                    setDueDraft(toLocalDateTimeInput(selectedAssignment.due_at));
                    setEditingDue((prev) => !prev);
                  }}
                  className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-[#F7F8F5] px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54]"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  <span>{editingDue ? "Close deadline editor" : "Edit deadline"}</span>
                </button>

                {selectedAssignment.source === "gmail" ? (
                  <>
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={() => {
                        setSavingEdit(true);
                        void onReclassifyAssignment(selectedAssignment.id, "material")
                          .then(() => setSelectedAssignmentId(null))
                          .finally(() => setSavingEdit(false));
                      }}
                      className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      <span>Move to Materials</span>
                    </button>
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={() => {
                        setSavingEdit(true);
                        void onReclassifyAssignment(selectedAssignment.id, "announcement")
                          .then(() => setSelectedAssignmentId(null))
                          .finally(() => setSavingEdit(false));
                      }}
                      className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
                    >
                      <Megaphone className="h-3.5 w-3.5" />
                      <span>Move to Announcements</span>
                    </button>
                  </>
                ) : null}

                {selectedAssignment.source === "manual" ? (
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => {
                      setSavingEdit(true);
                      void onDeleteManualAssignment(
                        selectedAssignment.id,
                        selectedAssignment.title
                      )
                        .then(() => setSelectedAssignmentId(null))
                        .finally(() => setSavingEdit(false));
                    }}
                    className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#B91C1C] hover:border-[#B91C1C] disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete task</span>
                  </button>
                ) : null}
              </div>

              {editingDue ? (
                <div className="mt-3 border border-[#0F6B54]/30 bg-[#F7F8F5] p-3.5">
                  <label className="block text-xs font-medium text-[#14211D]">
                    Set deadline (local date and time)
                  </label>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      type="datetime-local"
                      value={dueDraft}
                      onChange={(e) => setDueDraft(e.target.value)}
                      className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
                    />
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={() => void handleSaveDeadline(selectedAssignment)}
                      className="bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                    >
                      Save deadline
                    </button>
                    {selectedAssignment.due_at ? (
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => void handleClearDeadline(selectedAssignment)}
                        className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#B91C1C] hover:border-[#B91C1C] disabled:opacity-50"
                      >
                        Clear deadline
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setEditingDue(false)}
                      className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#52625D]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              <dl className="mt-4 grid grid-cols-2 gap-3 border border-[#D9E0DB] bg-[#F7F8F5] p-3.5 text-xs">
                <div>
                  <dt className="text-[#52625D]">Deadline</dt>
                  <dd className="mt-0.5 font-medium text-[#14211D]">
                    {formatLocalDeadline(
                      selectedAssignment.due_at,
                      selectedAssignment.has_due_time
                    )}
                    {selectedAssignment.user_edited_due ? " (edited)" : ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#52625D]">Time remaining</dt>
                  <dd className="tabular-nums mt-0.5 font-semibold text-[#14211D]">
                    {formatCountdown(selectedAssignment.due_at, nowMs)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#52625D]">Status</dt>
                  <dd className="mt-0.5 font-medium text-[#14211D]">
                    {statusLabel(selectedAssignment)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#52625D]">Points</dt>
                  <dd className="tabular-nums mt-0.5 font-medium text-[#14211D]">
                    {selectedAssignment.max_points !== null
                      ? `${selectedAssignment.max_points} pts`
                      : selectedAssignment.source === "gmail"
                        ? "Faculty email"
                        : selectedAssignment.source === "manual"
                          ? "Manual task"
                          : "Ungraded"}
                  </dd>
                </div>
              </dl>

              <div className="mt-5">
                <h3 className="text-xs font-medium text-[#52625D]">Instructions</h3>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-[#14211D]">
                  {selectedAssignment.description || "No description provided by the teacher."}
                </p>
              </div>

              <AttachmentList attachments={selectedAssignment.attachments} />
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-[#D9E0DB] pt-4">
              <button
                type="button"
                onClick={() => setSelectedAssignmentId(null)}
                className="border border-[#D9E0DB] px-4 py-2 text-xs font-medium text-[#14211D] hover:bg-[#F7F8F5]"
              >
                Close
              </button>
              {selectedAssignment.alternate_link ? (
                <a
                  href={selectedAssignment.alternate_link}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 bg-[#0F6B54] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B5240]"
                >
                  <span>
                    {selectedAssignment.source === "gmail"
                      ? "Open in Gmail"
                      : "Open in Google Classroom"}
                  </span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : null}
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
