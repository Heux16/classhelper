import {
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Course, UserPreferences } from "../api/client";
import { getCourseColor } from "../utils/time";

interface SemesterOrganizerProps {
  courses: Course[];
  removedCourses: Course[];
  preferences: UserPreferences;
  initialFilter?: string;
  onUpdatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  onUpdateCourse: (
    courseId: number,
    patch: { is_muted?: boolean; semester?: string | null }
  ) => Promise<void>;
  onBulkAssignSemester: (courseIds: number[], semester: string | null) => Promise<void>;
  onDeleteCourse: (courseId: number, courseName: string) => Promise<void>;
  onBulkDeleteCourses: (courseIds: number[]) => Promise<void>;
  onRestoreCourse: (courseId: number, semester?: string | null) => Promise<void>;
}

export function SemesterOrganizer({
  courses,
  removedCourses,
  preferences,
  initialFilter = "all",
  onUpdatePreferences,
  onUpdateCourse,
  onBulkAssignSemester,
  onDeleteCourse,
  onBulkDeleteCourses,
  onRestoreCourse,
}: SemesterOrganizerProps) {
  const [filterSem, setFilterSem] = useState<string>(initialFilter);
  const [search, setSearch] = useState("");
  const [newSemesterInput, setNewSemesterInput] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkTarget, setBulkTarget] = useState<string>(
    preferences.current_semester || preferences.semesters[0] || ""
  );
  const [confirmRowDeleteId, setConfirmRowDeleteId] = useState<number | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setFilterSem(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => courses.some((c) => c.id === id)));
  }, [courses]);

  const semesterOptions = useMemo(() => {
    const set = new Set<string>(preferences.semesters);
    if (preferences.current_semester) set.add(preferences.current_semester);
    for (const c of courses) {
      if (c.semester) set.add(c.semester);
    }
    return Array.from(set);
  }, [preferences.semesters, preferences.current_semester, courses]);

  const countsBySemester = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const c of courses) {
      if (!c.semester) {
        uncategorized += 1;
      } else {
        counts.set(c.semester, (counts.get(c.semester) || 0) + 1);
      }
    }
    return { counts, uncategorized };
  }, [courses]);

  const visibleCourses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return courses.filter((c) => {
      if (filterSem === "uncategorized" && c.semester !== null) return false;
      if (filterSem !== "all" && filterSem !== "uncategorized" && c.semester !== filterSem) {
        return false;
      }
      if (q) {
        const hay = `${c.name} ${c.section || ""} ${c.semester || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [courses, filterSem, search]);

  const visibleIds = useMemo(() => visibleCourses.map((c) => c.id), [visibleCourses]);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));

  const toggleSelect = (id: number) => {
    setConfirmBulkDelete(false);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllVisible = () => {
    setConfirmBulkDelete(false);
    if (allVisibleSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleAddSemester = async () => {
    const cleaned = newSemesterInput.trim().replace(/\s+/g, " ");
    if (!cleaned) return;
    if (["all", "current", "uncategorized"].includes(cleaned.toLowerCase())) return;
    const nextList = semesterOptions.includes(cleaned)
      ? semesterOptions
      : [...semesterOptions, cleaned];
    setBusy(true);
    try {
      await onUpdatePreferences({ semesters: nextList });
      setNewSemesterInput("");
      setBulkTarget(cleaned);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyBulkSemester = async () => {
    if (!selectedIds.length) return;
    setBusy(true);
    try {
      const target = bulkTarget === "" ? null : bulkTarget;
      await onBulkAssignSemester(selectedIds, target);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (!selectedIds.length) return;
    setBusy(true);
    try {
      await onBulkDeleteCourses(selectedIds);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSingleDelete = async (course: Course) => {
    setBusy(true);
    try {
      await onDeleteCourse(course.id, course.name);
      setConfirmRowDeleteId(null);
    } finally {
      setBusy(false);
    }
  };

  const activeTabSemesters = useMemo(() => {
    return semesterOptions.filter(
      (sem) =>
        (countsBySemester.counts.get(sem) || 0) > 0 ||
        sem === preferences.current_semester ||
        sem === filterSem
    );
  }, [semesterOptions, countsBySemester.counts, preferences.current_semester, filterSem]);

  return (
    <section id="semester-organizer" className="border border-[#D9E0DB] bg-white">
      <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-5 py-3.5">
        <h2 className="text-sm font-semibold text-[#14211D]">
          Semesters and subject categorization
        </h2>
      </div>

      <div className="divide-y divide-[#D9E0DB]">
        {/* Current Semester control */}
        <div className="flex flex-col justify-between gap-4 px-5 py-4 lg:flex-row lg:items-center">
          <div>
            <p className="text-sm font-medium text-[#14211D]">Current semester</p>
            <p className="mt-0.5 text-xs text-[#52625D]">
              {preferences.current_semester
                ? `Showing deadlines, alerts, and reminders only for ${preferences.current_semester}. New Classroom subjects will arrive as Uncategorized so you can assign them when your next semester begins.`
                : "No current semester selected — showing subjects from all semesters."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Current semester"
              value={preferences.current_semester ?? ""}
              onChange={(e) => {
                const next = e.target.value || null;
                void onUpdatePreferences({ current_semester: next });
                if (next) setBulkTarget(next);
              }}
              className="border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-semibold text-[#14211D]"
            >
              <option value="">All semesters (no filter)</option>
              {semesterOptions.map((sem) => (
                <option key={sem} value={sem}>
                  {sem} ({countsBySemester.counts.get(sem) || 0} subjects)
                </option>
              ))}
            </select>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddSemester();
              }}
              className="flex items-center gap-1.5"
            >
              <input
                type="text"
                value={newSemesterInput}
                onChange={(e) => setNewSemesterInput(e.target.value)}
                placeholder="Add semester label"
                maxLength={64}
                className="w-40 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] placeholder:text-[#52625D]"
              />
              <button
                type="submit"
                disabled={busy || !newSemesterInput.trim()}
                className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] hover:text-[#0F6B54] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </form>
          </div>
        </div>

        {/* Filter & bulk assign / delete toolbar */}
        <div className="space-y-3 px-5 py-3.5">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setFilterSem("all")}
                className={`border px-2.5 py-1 text-xs font-medium ${
                  filterSem === "all"
                    ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                    : "border-[#D9E0DB] bg-white text-[#52625D] hover:text-[#14211D]"
                }`}
              >
                All ({courses.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterSem("uncategorized")}
                className={`border px-2.5 py-1 text-xs font-medium ${
                  filterSem === "uncategorized"
                    ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                    : "border-[#D9E0DB] bg-white text-[#52625D] hover:text-[#14211D]"
                }`}
              >
                Uncategorized ({countsBySemester.uncategorized})
              </button>
              {activeTabSemesters.map((sem) => (
                <button
                  key={sem}
                  type="button"
                  onClick={() => setFilterSem(sem)}
                  className={`border px-2.5 py-1 text-xs font-medium ${
                    filterSem === sem
                      ? "border-[#0F6B54] bg-[#E6F2EE] text-[#0F6B54]"
                      : "border-[#D9E0DB] bg-white text-[#52625D] hover:text-[#14211D]"
                  }`}
                >
                  {sem} ({countsBySemester.counts.get(sem) || 0})
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#52625D]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter subjects"
                className="w-48 border border-[#D9E0DB] bg-white py-1.5 pr-3 pl-8 text-xs text-[#14211D] placeholder:text-[#52625D]"
              />
            </div>
          </div>

          {courses.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#D9E0DB] bg-[#F7F8F5] px-3 py-2 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-[#14211D]">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  className="h-3.5 w-3.5 accent-[#0F6B54]"
                />
                <span>Select all visible ({visibleCourses.length})</span>
              </label>

              {selectedIds.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[#14211D]">
                    {selectedIds.length} selected:
                  </span>
                  <select
                    aria-label="Bulk assign semester"
                    value={bulkTarget}
                    onChange={(e) => setBulkTarget(e.target.value)}
                    className="border border-[#D9E0DB] bg-white px-2 py-1 text-xs text-[#14211D]"
                  >
                    <option value="">Uncategorized</option>
                    {semesterOptions.map((sem) => (
                      <option key={sem} value={sem}>
                        {sem}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleApplyBulkSemester()}
                    className="inline-flex items-center gap-1 bg-[#0F6B54] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Assign</span>
                  </button>

                  {confirmBulkDelete ? (
                    <span className="flex items-center gap-1.5 border border-[#B91C1C]/30 bg-[#FEF2F2] px-2 py-1">
                      <span className="text-[#B91C1C]">Delete tasks &amp; alerts too?</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleConfirmBulkDelete()}
                        className="bg-[#B91C1C] px-2 py-0.5 font-medium text-white hover:bg-[#991B1B] disabled:opacity-50"
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmBulkDelete(false)}
                        className="border border-[#D9E0DB] bg-white px-2 py-0.5 text-[#52625D] hover:text-[#14211D]"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmBulkDelete(true)}
                      className="inline-flex items-center gap-1 border border-[#B91C1C]/40 bg-white px-2.5 py-1 text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete selected</span>
                    </button>
                  )}
                </div>
              ) : (
                <span className="text-[#52625D]">
                  Select subjects to assign a semester or delete old subjects
                </span>
              )}
            </div>
          ) : null}
        </div>

        {/* Active course list */}
        {courses.length === 0 ? (
          <p className="px-5 py-4 text-xs text-[#52625D]">
            No active subjects in ClassHelper. Sync Classroom or restore a removed subject below.
          </p>
        ) : visibleCourses.length === 0 ? (
          <p className="px-5 py-4 text-xs text-[#52625D]">
            No subjects match this semester filter.
          </p>
        ) : (
          <ul className="divide-y divide-[#D9E0DB]">
            {visibleCourses.map((course) => {
              const checked = selectedIds.includes(course.id);
              const confirmingDelete = confirmRowDeleteId === course.id;
              return (
                <li
                  key={course.id}
                  className="flex flex-col justify-between gap-3 px-5 py-3.5 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${course.name}`}
                      checked={checked}
                      onChange={() => toggleSelect(course.id)}
                      className="h-4 w-4 shrink-0 accent-[#0F6B54]"
                    />
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: getCourseColor(course.color_index) }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium text-[#14211D]">
                          {course.name}
                        </p>
                        {course.source === "gmail" ? (
                          <span className="shrink-0 border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52625D]">
                            Gmail
                          </span>
                        ) : null}
                      </div>
                      {course.section ? (
                        <p className="truncate text-xs text-[#52625D]">
                          {course.section}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-3 pl-7 sm:pl-0">
                    <select
                      aria-label={`Semester for ${course.name}`}
                      value={course.semester ?? ""}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        void onUpdateCourse(course.id, { semester: val });
                      }}
                      className="border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs text-[#14211D]"
                    >
                      <option value="">Uncategorized</option>
                      {semesterOptions.map((sem) => (
                        <option key={sem} value={sem}>
                          {sem}
                        </option>
                      ))}
                    </select>

                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#52625D]">
                      <input
                        type="checkbox"
                        checked={!course.is_muted}
                        onChange={(e) =>
                          void onUpdateCourse(course.id, { is_muted: !e.target.checked })
                        }
                        className="h-4 w-4 accent-[#0F6B54]"
                      />
                      <span>{course.is_muted ? "Muted" : "Alerts on"}</span>
                    </label>

                    {confirmingDelete ? (
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleConfirmSingleDelete(course)}
                          className="bg-[#B91C1C] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#991B1B] disabled:opacity-50"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmRowDeleteId(null)}
                          className="border border-[#D9E0DB] bg-white px-2 py-1 text-xs text-[#52625D] hover:text-[#14211D]"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmRowDeleteId(course.id)}
                        title="Delete subject and skip on future syncs"
                        aria-label={`Delete ${course.name}`}
                        className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2 py-1 text-xs text-[#52625D] hover:border-[#B91C1C] hover:text-[#B91C1C] disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Removed subjects disclosure */}
        {removedCourses.length > 0 ? (
          <div>
            <button
              type="button"
              onClick={() => setShowRemoved((prev) => !prev)}
              className="flex w-full items-center justify-between bg-[#F7F8F5] px-5 py-3 text-left text-xs font-medium text-[#52625D] hover:text-[#14211D]"
            >
              <span className="flex items-center gap-2">
                {showRemoved ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>
                  Removed subjects ({removedCourses.length}) — deleted from website and skipped on sync
                </span>
              </span>
            </button>
            {showRemoved ? (
              <ul className="divide-y divide-[#D9E0DB] border-t border-[#D9E0DB] bg-[#F7F8F5]">
                {removedCourses.map((course) => (
                  <li
                    key={course.id}
                    className="flex items-center justify-between gap-4 px-5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[#52625D]">{course.name}</p>
                      {course.section ? (
                        <p className="truncate text-[11px] text-[#52625D]/80">
                          {course.section}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void onRestoreCourse(course.id, preferences.current_semester)
                      }
                      className="inline-flex shrink-0 items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#0F6B54] hover:border-[#0F6B54] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>
                        {preferences.current_semester
                          ? `Restore to ${preferences.current_semester}`
                          : "Restore"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
