import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  api,
  type AcademicHoliday,
  type Announcement,
  type AppNotification,
  type Assignment,
  type AttendanceStatus,
  type AttendanceSummaryResponse,
  type AuthUser,
  type Course,
  type CourseMaterial,
  type DayScheduleResponse,
  type ScheduleSession,
  type SyncStats,
  type TimetableSlot,
  type UserPreferences,
} from "./api/client";
import { AnnouncementsView } from "./components/AnnouncementsView";
import { AppShell, type ActiveTab } from "./components/AppShell";
import { CalendarView } from "./components/CalendarView";
import { DeadlinesView } from "./components/DeadlinesView";
import { MaterialsView } from "./components/MaterialsView";
import { NotificationsView } from "./components/NotificationsView";
import { ScheduleView, type ScheduleSubTab } from "./components/ScheduleView";
import { SettingsView } from "./components/SettingsView";
import { SignInView } from "./components/SignInView";
import { ToastBanner, type ToastItem } from "./components/ToastBanner";
import { useNotificationStream } from "./hooks/useNotificationStream";
import { useNow } from "./hooks/useNow";
import { usePushNotifications } from "./hooks/usePushNotifications";

function getLocalIsoDate(dateObj = new Date()): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);

  const [allCourses, setAllCourses] = useState<Course[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [materials, setMaterials] = useState<CourseMaterial[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [todaySchedule, setTodaySchedule] = useState<DayScheduleResponse | null>(null);
  const [timetableSlots, setTimetableSlots] = useState<TimetableSlot[]>([]);
  const [attendanceSummary, setAttendanceSummary] =
    useState<AttendanceSummaryResponse | null>(null);
  const [holidays, setHolidays] = useState<AcademicHoliday[]>([]);

  const [activeTab, setActiveTab] = useState<ActiveTab>("calendar");
  const [scheduleSubTab, setScheduleSubTab] = useState<ScheduleSubTab>("today");
  const [organizerInitialFilter, setOrganizerInitialFilter] = useState<string>("all");
  const [semesterScope, setSemesterScope] = useState<string>("current");
  const [selectedCourseId, setSelectedCourseId] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const nowMs = useNow(1000);
  const push = usePushNotifications(Boolean(user));

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 6000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const loadWorkspaceData = useCallback(
    async (scopeOverride?: string) => {
      const activeScope = scopeOverride ?? semesterScope;
      setDataLoading(true);
      try {
        const todayIso = getLocalIsoDate();
        const [
          courseRes,
          assignRes,
          annRes,
          matRes,
          notifRes,
          prefRes,
          dayRes,
          ttRes,
          attRes,
          holRes,
        ] = await Promise.all([
          api.listCourses("all", true),
          api.listAssignments({ semester: activeScope }),
          api.listAnnouncements({ semester: activeScope }),
          api.listMaterials({ semester: activeScope }),
          api.listNotifications({ semester: activeScope, limit: 100 }),
          api.getPreferences(),
          api.getDaySchedule(todayIso, activeScope),
          api.listTimetable(activeScope),
          api.getAttendanceSummary(activeScope),
          api.listHolidays(),
        ]);
        setAllCourses(courseRes.items);
        setAssignments(assignRes.items);
        setAnnouncements(annRes.items);
        setMaterials(matRes.items);
        setNotifications(notifRes.items);
        setUnreadCount(notifRes.unread_count);
        setPreferences(prefRes);
        setTodaySchedule(dayRes);
        setTimetableSlots(ttRes.items);
        setAttendanceSummary(attRes);
        setHolidays(holRes.items);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setUser(null);
        }
      } finally {
        setDataLoading(false);
      }
    },
    [semesterScope]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const me = await api.getMe();
        if (!active) return;
        setUser(me);
        setUnreadCount(me.unread_count);
        await loadWorkspaceData("current");
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setAuthLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // Initial bootstrap only; subsequent scope reloads use loadWorkspaceData directly
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeCourses = useMemo(
    () => allCourses.filter((c) => !c.is_removed),
    [allCourses]
  );

  const removedCourses = useMemo(
    () => allCourses.filter((c) => Boolean(c.is_removed)),
    [allCourses]
  );

  const uncategorizedCount = useMemo(
    () => activeCourses.filter((c) => c.semester === null).length,
    [activeCourses]
  );

  const currentSemester = preferences?.current_semester ?? null;

  const semesterOptions = useMemo(() => {
    const set = new Set<string>(preferences?.semesters || []);
    if (currentSemester) set.add(currentSemester);
    for (const c of activeCourses) {
      if (c.semester) set.add(c.semester);
    }
    return Array.from(set);
  }, [preferences?.semesters, currentSemester, activeCourses]);

  const scopedCourses = useMemo(() => {
    if (semesterScope === "all") return activeCourses;
    if (semesterScope === "uncategorized") {
      return activeCourses.filter((c) => c.semester === null);
    }
    if (semesterScope === "current") {
      if (!currentSemester) return activeCourses;
      return activeCourses.filter((c) => c.semester === currentSemester);
    }
    return activeCourses.filter((c) => c.semester === semesterScope);
  }, [activeCourses, semesterScope, currentSemester]);

  useEffect(() => {
    if (
      selectedCourseId !== null &&
      !scopedCourses.some((c) => c.id === selectedCourseId)
    ) {
      setSelectedCourseId(null);
    }
  }, [scopedCourses, selectedCourseId]);

  const handleChangeSemesterScope = (nextScope: string) => {
    setSemesterScope(nextScope);
    setSelectedCourseId(null);
    void loadWorkspaceData(nextScope);
  };

  const openOrganizerWithFilter = (filter: string) => {
    setOrganizerInitialFilter(filter);
    setActiveTab("settings");
    window.requestAnimationFrame(() => {
      document.getElementById("semester-organizer")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  };

  const handleStreamNotification = useCallback(
    (notif: AppNotification) => {
      const targetMatch =
        notif.course_id === null ||
        semesterScope === "all" ||
        (semesterScope === "uncategorized" && !notif.course_semester) ||
        (semesterScope === "current" &&
          (!currentSemester || notif.course_semester === currentSemester)) ||
        notif.course_semester === semesterScope;

      if (targetMatch) {
        setNotifications((prev) => {
          if (prev.some((p) => p.id === notif.id)) return prev;
          return [notif, ...prev];
        });
        if (!notif.is_read) {
          setUnreadCount((c) => c + 1);
        }
        if (notif.kind !== "sync_summary") {
          pushToast({
            tone: "info",
            title: notif.title,
            body: notif.body,
          });
          if (push.mode === "local") {
            void push.showLocalNotification(
              notif.title,
              notif.body,
              notif.target_url || "/",
              `classhelper-notif-${notif.id}`
            );
          }
        }
      }
      void loadWorkspaceData();
    },
    [
      currentSemester,
      loadWorkspaceData,
      push.mode,
      push.showLocalNotification,
      pushToast,
      semesterScope,
    ]
  );

  const handleStreamSyncCompleted = useCallback(
    (stats: SyncStats) => {
      setUser((prev) =>
        prev
          ? {
              ...prev,
              initial_sync_completed: true,
              last_synced_at: stats.last_synced_at,
              last_sync_error: null,
            }
          : prev
      );
      void loadWorkspaceData();
    },
    [loadWorkspaceData]
  );

  const handleStreamSyncError = useCallback(
    (message: string) => {
      pushToast({
        tone: "error",
        title: "Classroom sync error",
        body: message,
      });
    },
    [pushToast]
  );

  useNotificationStream({
    enabled: Boolean(user),
    onNotification: handleStreamNotification,
    onSyncCompleted: handleStreamSyncCompleted,
    onSyncError: handleStreamSyncError,
  });

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const stats = await api.triggerSync();
      setUser((prev) =>
        prev
          ? {
              ...prev,
              initial_sync_completed: true,
              last_synced_at: stats.last_synced_at,
              last_sync_error: null,
            }
          : prev
      );
      await loadWorkspaceData();
      const changeTotal =
        stats.new_assignments +
        stats.deadline_changes +
        stats.new_announcements +
        stats.new_materials +
        stats.reminders_sent;
      pushToast({
        tone: "success",
        title: "Classroom synced",
        body:
          changeTotal > 0
            ? `Found ${changeTotal} new update${changeTotal === 1 ? "" : "s"} across ${stats.courses} active courses.`
            : `Checked ${stats.courses} active courses — everything is up to date.`,
      });
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Sync failed",
        body: err instanceof Error ? err.message : "Could not reach Google Classroom.",
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleMarkRead = async (id: number) => {
    const res = await api.markNotificationRead(id, semesterScope);
    setNotifications((prev) =>
      prev.map((item) => (item.id === id ? { ...item, is_read: true } : item))
    );
    setUnreadCount(res.unread_count);
  };

  const handleMarkAllRead = async () => {
    await api.markAllNotificationsRead(semesterScope);
    setNotifications((prev) => prev.map((item) => ({ ...item, is_read: true })));
    setUnreadCount(0);
  };

  const handleUpdatePreferences = async (patch: Partial<UserPreferences>) => {
    const updated = await api.updatePreferences(patch);
    setPreferences(updated);
    if ("current_semester" in patch) {
      setSemesterScope("current");
      setSelectedCourseId(null);
      await loadWorkspaceData("current");
    } else {
      await loadWorkspaceData();
    }
    pushToast({
      tone: "success",
      title:
        "current_semester" in patch
          ? updated.current_semester
            ? `Current semester set to ${updated.current_semester}`
            : "Showing all semesters"
          : "Saved preferences",
    });
  };

  const handleUpdateCourse = async (
    courseId: number,
    patch: { is_muted?: boolean; semester?: string | null }
  ) => {
    await api.updateCourse(courseId, patch);
    await loadWorkspaceData();
  };

  const handleBulkAssignSemester = async (
    courseIds: number[],
    semester: string | null
  ) => {
    const res = await api.bulkAssignSemester(courseIds, semester);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title: semester
        ? `Assigned ${res.updated} subject${res.updated === 1 ? "" : "s"} to ${semester}`
        : `Cleared semester for ${res.updated} subject${res.updated === 1 ? "" : "s"}`,
    });
  };

  const handleDeleteCourse = async (courseId: number, courseName: string) => {
    await api.deleteCourse(courseId);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title: `Removed ${courseName}`,
      body: "All its tasks and notifications were cleared and future syncs will skip it.",
    });
  };

  const handleBulkDeleteCourses = async (courseIds: number[]) => {
    const res = await api.bulkDeleteCourses(courseIds);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title: `Removed ${res.deleted} subject${res.deleted === 1 ? "" : "s"}`,
      body: "Cleared all tasks and alerts for those subjects and skipped future syncs.",
    });
  };

  const handleRestoreCourse = async (
    courseId: number,
    semester?: string | null
  ) => {
    const restored = await api.restoreCourse(courseId, semester);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title: `Restored ${restored.name}`,
      body: restored.semester
        ? `Added back to ${restored.semester}.`
        : "Added back as uncategorized.",
    });
  };

  const handleUpdateAssignment = async (
    assignmentId: number,
    patch: { is_done?: boolean; due_at?: string | null; has_due_time?: boolean }
  ) => {
    const updated = await api.updateAssignment(assignmentId, patch);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title:
        "is_done" in patch
          ? patch.is_done
            ? `Marked "${updated.title}" as done`
            : `Marked "${updated.title}" as pending`
          : "Updated assignment deadline",
    });
  };

  const handleReclassifyAssignment = async (
    assignmentId: number,
    target: "material" | "announcement"
  ) => {
    await api.reclassifyAssignment(assignmentId, target);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title:
        target === "material" ? "Moved to Materials" : "Moved to Announcements",
      body: "Reclassified this Gmail item and removed it from Deadlines.",
    });
  };

  const handleCreateManualAssignment = async (payload: {
    title: string;
    course_id?: number | null;
    work_type: "EXAM" | "QUIZ" | "LAB" | "VIVA" | "PERSONAL" | "ASSIGNMENT";
    due_at?: string | null;
    has_due_time?: boolean;
    description?: string | null;
  }) => {
    const created = await api.createManualAssignment(payload);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title: `Added "${created.title}"`,
      body: created.due_at
        ? "Live countdown and automatic deadline reminders are now active."
        : "Saved under Deadlines.",
    });
  };

  const handleDeleteManualAssignment = async (
    assignmentId: number,
    title: string
  ) => {
    await api.deleteManualAssignment(assignmentId);
    await loadWorkspaceData();
    pushToast({
      tone: "success",
      title: `Deleted "${title}"`,
    });
  };

  const handleCreateGmailSubject = async (payload: {
    name: string;
    faculty_email: string;
    semester?: string | null;
    subject_keywords?: string | null;
  }) => {
    const res = await api.createGmailSubject(payload);
    await loadWorkspaceData();
    const isQueued = Boolean(res.sync?.queued);
    const newItems =
      Number(res.sync?.new_assignments || 0) +
      Number(res.sync?.new_announcements || 0) +
      Number(res.sync?.new_materials || 0);
    pushToast({
      tone: "success",
      title: `Added Gmail subject "${res.course.name}"`,
      body: isQueued
        ? "Scanning recent faculty emails in the background — new deadlines and materials will appear automatically."
        : newItems > 0
          ? `Imported ${newItems} item${newItems === 1 ? "" : "s"} from recent faculty emails.`
          : "New emails from this faculty address will sync automatically.",
    });
  };

  const handleDiscoverGmailSenders = async () => {
    const res = await api.discoverGmailSenders();
    return res.items;
  };

  const handleSyncGmail = async () => {
    try {
      const stats = await api.triggerGmailSync();
      await loadWorkspaceData();
      const total =
        stats.new_assignments + stats.new_announcements + stats.new_materials + stats.reminders_sent;
      pushToast({
        tone: "success",
        title: "Checked faculty Gmail",
        body:
          total > 0
            ? `Imported ${total} new item${total === 1 ? "" : "s"}.`
            : "No new faculty emails found.",
      });
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Gmail check failed",
        body: err instanceof Error ? err.message : "Could not check Gmail.",
      });
    }
  };

  const handleRescanGmailSubject = async (courseId: number, courseName: string) => {
    try {
      const res = await api.rescanGmailSubject(courseId);
      await loadWorkspaceData();
      if (res.status === "rescan_started") {
        pushToast({
          tone: "success",
          title: `Re-scanning ${courseName}`,
          body: "Cleared old items and scanning up to 180 days of faculty emails in the background.",
        });
      } else {
        pushToast({
          tone: "success",
          title: `Re-scanned ${courseName}`,
          body: "Re-imported emails cleanly across all categories.",
        });
      }
    } catch (err) {
      pushToast({
        tone: "error",
        title: `Could not re-scan ${courseName}`,
        body: err instanceof Error ? err.message : "Re-scan request failed.",
      });
    }
  };

  const refreshScheduleData = useCallback(async () => {
    try {
      const todayIso = getLocalIsoDate();
      const [dayRes, ttRes, attRes, holRes] = await Promise.all([
        api.getDaySchedule(todayIso, semesterScope),
        api.listTimetable(semesterScope),
        api.getAttendanceSummary(semesterScope),
        api.listHolidays(),
      ]);
      setTodaySchedule(dayRes);
      setTimetableSlots(ttRes.items);
      setAttendanceSummary(attRes);
      setHolidays(holRes.items);
    } catch {
      // Ignore transient refresh errors
    }
  }, [semesterScope]);

  const handleMarkTodayAttendance = async (
    session: ScheduleSession,
    status: AttendanceStatus | null
  ) => {
    try {
      await api.upsertAttendance({
        class_date: todaySchedule?.date || getLocalIsoDate(),
        timetable_slot_id: session.timetable_slot_id,
        extra_class_id: session.extra_class_id,
        status,
      });
      await refreshScheduleData();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Could not save attendance",
        body: err instanceof Error ? err.message : "Please try again.",
      });
    }
  };

  const openScheduleTab = (subtab: ScheduleSubTab = "today") => {
    setScheduleSubTab(subtab);
    setActiveTab("schedule");
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setAllCourses([]);
    setAssignments([]);
    setAnnouncements([]);
    setMaterials([]);
    setNotifications([]);
  };

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8F5] text-sm text-[#52625D]">
        Checking your ClassHelper session…
      </div>
    );
  }

  if (!user) {
    return <SignInView />;
  }

  return (
    <>
      <AppShell
        user={user}
        courses={scopedCourses}
        totalCourseCount={activeCourses.length}
        uncategorizedCount={uncategorizedCount}
        semesters={semesterOptions}
        currentSemester={currentSemester}
        semesterScope={semesterScope}
        onChangeSemesterScope={handleChangeSemesterScope}
        onOpenOrganizer={() => openOrganizerWithFilter("all")}
        onOpenUncategorized={() => openOrganizerWithFilter("uncategorized")}
        selectedCourseId={selectedCourseId}
        onSelectCourse={setSelectedCourseId}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        unreadCount={unreadCount}
        syncing={syncing}
        onSyncNow={() => void handleSyncNow()}
        onLogout={() => void handleLogout()}
        nowMs={nowMs}
      >
        {user.last_sync_error ? (
          <div className="mb-6 border border-[#B91C1C]/30 border-l-4 border-l-[#B91C1C] bg-[#FEF2F2] px-4 py-3 text-xs text-[#14211D]">
            <span className="font-semibold">Last sync reported an error: </span>
            <span className="text-[#52625D]">{user.last_sync_error}</span>
          </div>
        ) : null}

        {activeTab === "calendar" ? (
          <CalendarView
            assignments={assignments}
            courses={scopedCourses}
            timetableSlots={timetableSlots}
            holidays={holidays}
            attendanceSummary={attendanceSummary}
            selectedCourseId={selectedCourseId}
            currentSemester={currentSemester}
            semesterScope={semesterScope}
            nowMs={nowMs}
            onUpdateAssignment={handleUpdateAssignment}
            onCreateManualAssignment={handleCreateManualAssignment}
            onDeleteManualAssignment={handleDeleteManualAssignment}
            onScheduleChanged={refreshScheduleData}
            onOpenScheduleTab={openScheduleTab}
            onOpenDeadlines={() => setActiveTab("deadlines")}
            onToast={pushToast}
          />
        ) : null}

        {activeTab === "deadlines" ? (
          <DeadlinesView
            assignments={assignments}
            courses={scopedCourses}
            totalCoursesCount={activeCourses.length}
            currentSemester={currentSemester}
            semesterScope={semesterScope}
            onOpenOrganizer={() => openOrganizerWithFilter("all")}
            selectedCourseId={selectedCourseId}
            onSelectCourse={setSelectedCourseId}
            onUpdateAssignment={handleUpdateAssignment}
            onReclassifyAssignment={handleReclassifyAssignment}
            onCreateManualAssignment={handleCreateManualAssignment}
            onDeleteManualAssignment={handleDeleteManualAssignment}
            todaySchedule={todaySchedule}
            attendanceSummary={attendanceSummary}
            hasAnyTimetableSlots={timetableSlots.length > 0}
            onMarkTodayAttendance={handleMarkTodayAttendance}
            onOpenScheduleTab={openScheduleTab}
            nowMs={nowMs}
            loading={dataLoading && assignments.length === 0}
          />
        ) : null}

        {activeTab === "schedule" ? (
          <ScheduleView
            courses={scopedCourses}
            semesterScope={semesterScope}
            currentSemester={currentSemester}
            initialSubTab={scheduleSubTab}
            timetableSlots={timetableSlots}
            attendanceSummary={attendanceSummary}
            holidays={holidays}
            onScheduleChanged={refreshScheduleData}
            onToast={pushToast}
          />
        ) : null}

        {activeTab === "notifications" ? (
          <NotificationsView
            notifications={notifications}
            unreadCount={unreadCount}
            nowMs={nowMs}
            onMarkRead={handleMarkRead}
            onMarkAllRead={handleMarkAllRead}
            loading={dataLoading && notifications.length === 0}
          />
        ) : null}

        {activeTab === "announcements" ? (
          <AnnouncementsView
            announcements={announcements}
            courses={scopedCourses}
            selectedCourseId={selectedCourseId}
            onSelectCourse={setSelectedCourseId}
            nowMs={nowMs}
            loading={dataLoading && announcements.length === 0}
          />
        ) : null}

        {activeTab === "materials" ? (
          <MaterialsView
            materials={materials}
            courses={scopedCourses}
            selectedCourseId={selectedCourseId}
            onSelectCourse={setSelectedCourseId}
            nowMs={nowMs}
            loading={dataLoading && materials.length === 0}
          />
        ) : null}

        {activeTab === "settings" ? (
          <SettingsView
            user={user}
            courses={activeCourses}
            removedCourses={removedCourses}
            preferences={preferences}
            organizerInitialFilter={organizerInitialFilter}
            push={push}
            onUpdatePreferences={handleUpdatePreferences}
            onUpdateCourse={handleUpdateCourse}
            onBulkAssignSemester={handleBulkAssignSemester}
            onDeleteCourse={handleDeleteCourse}
            onBulkDeleteCourses={handleBulkDeleteCourses}
            onRestoreCourse={handleRestoreCourse}
            onCreateGmailSubject={handleCreateGmailSubject}
            onDiscoverGmailSenders={handleDiscoverGmailSenders}
            onSyncGmail={handleSyncGmail}
            onRescanGmailSubject={handleRescanGmailSubject}
            onLogout={() => void handleLogout()}
          />
        ) : null}
      </AppShell>

      <ToastBanner toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
