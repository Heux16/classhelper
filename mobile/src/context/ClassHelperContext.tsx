import NetInfo from "@react-native-community/netinfo";
import * as Haptics from "expo-haptics";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  api,
  ApiError,
  getStoredSessionToken,
  setStoredSessionToken,
} from "../api/client";
import type {
  AcademicHoliday,
  Announcement,
  AppNotification,
  Assignment,
  AttendanceStatus,
  AttendanceSummaryResponse,
  AuthUser,
  ClassType,
  Course,
  CourseMaterial,
  DayScheduleResponse,
  ManualWorkType,
  ScheduleSession,
  TimetableSlot,
  UserPreferences,
  WidgetSummaryResponse,
} from "../api/types";
import {
  registerForMobilePushNotifications,
  unregisterMobilePushNotifications,
} from "../notifications/pushManager";
import {
  applyAttendanceToWidgetSummary,
  clearOfflineData,
  EMPTY_SNAPSHOT,
  enqueueAttendanceAction,
  loadAttendanceQueue,
  loadOfflineSnapshot,
  saveAttendanceQueue,
  saveOfflineSnapshot,
  type OfflineSnapshot,
} from "../storage/offlineStore";
import { toLocalIso } from "../utils/time";
import { refreshAllAndroidWidgets } from "../widgets/refreshWidgets";

interface ClassHelperContextValue {
  bootstrapping: boolean;
  isAuthenticated: boolean;
  isOnline: boolean;
  syncing: boolean;
  pendingOfflineCount: number;
  lastUpdatedAt: string | null;

  user: AuthUser | null;
  courses: Course[];
  assignments: Assignment[];
  announcements: Announcement[];
  materials: CourseMaterial[];
  notifications: AppNotification[];
  unreadCount: number;
  preferences: UserPreferences | null;
  timetableSlots: TimetableSlot[];
  holidays: AcademicHoliday[];
  todaySchedule: DayScheduleResponse | null;
  attendanceSummary: AttendanceSummaryResponse | null;
  widgetSummary: WidgetSummaryResponse | null;

  completeMobileLogin: (token: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshAll: (options?: { silent?: boolean }) => Promise<void>;
  triggerRemoteSync: () => Promise<string>;
  markAttendance: (
    classDate: string,
    session: ScheduleSession,
    status: AttendanceStatus | null
  ) => Promise<{ queuedOffline: boolean }>;
  createManualTask: (payload: {
    title: string;
    course_id?: number | null;
    work_type: ManualWorkType;
    due_at?: string | null;
    has_due_time?: boolean;
    description?: string | null;
  }) => Promise<void>;
  toggleAssignmentDone: (assignmentId: number, isDone: boolean) => Promise<void>;
  deleteManualTask: (assignmentId: number) => Promise<void>;
  addTimetableSlot: (payload: {
    course_id: number;
    day_of_week: number;
    start_time: string;
    duration_hours: 1 | 2;
    class_type: ClassType;
    room?: string | null;
  }) => Promise<void>;
  removeTimetableSlot: (slotId: number) => Promise<void>;
  addExtraClass: (payload: {
    course_id: number;
    class_date: string;
    start_time: string;
    duration_hours: 1 | 2;
    class_type: ClassType;
    room?: string | null;
    note?: string | null;
  }) => Promise<void>;
  addHoliday: (payload: {
    start_date: string;
    end_date?: string | null;
    name: string;
  }) => Promise<void>;
  removeHoliday: (holidayId: number) => Promise<void>;
  markNotificationRead: (id: number) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  flushOfflineQueue: () => Promise<number>;
}

const ClassHelperContext = createContext<ClassHelperContextValue | null>(null);

export function ClassHelperProvider({ children }: { children: React.ReactNode }) {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [hasToken, setHasToken] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [snapshot, setSnapshot] = useState<OfflineSnapshot>(EMPTY_SNAPSHOT);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  const commitSnapshot = useCallback((updater: (prev: OfflineSnapshot) => OfflineSnapshot) => {
    setSnapshot((prev) => {
      const next = updater(prev);
      void saveOfflineSnapshot(next);
      return next;
    });
  }, []);

  const flushOfflineQueue = useCallback(async (): Promise<number> => {
    const queue = await loadAttendanceQueue();
    if (queue.length === 0) {
      setPendingOfflineCount(0);
      return 0;
    }
    const remaining = [];
    let syncedCount = 0;
    for (const item of queue) {
      try {
        await api.upsertAttendance({
          class_date: item.class_date,
          timetable_slot_id: item.timetable_slot_id,
          extra_class_id: item.extra_class_id,
          status: item.status,
        });
        syncedCount += 1;
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401) {
          // Drop permanently invalid queued item
          continue;
        }
        remaining.push(item);
      }
    }
    await saveAttendanceQueue(remaining);
    setPendingOfflineCount(remaining.length);
    return syncedCount;
  }, []);

  const refreshAll = useCallback(
    async (options?: { silent?: boolean }) => {
      const token = await getStoredSessionToken();
      if (!token) return;
      if (!options?.silent) setSyncing(true);
      try {
        await flushOfflineQueue();

        const todayIso = toLocalIso();
        const [
          me,
          prefs,
          coursesRes,
          assignmentsRes,
          announcementsRes,
          materialsRes,
          notificationsRes,
          timetableRes,
          holidaysRes,
          todayRes,
          attendanceRes,
          widgetRes,
        ] = await Promise.all([
          api.getMe(),
          api.getPreferences(),
          api.listCourses("current"),
          api.listAssignments({ semester: "current" }),
          api.listAnnouncements("current"),
          api.listMaterials("current"),
          api.listNotifications("current", 60),
          api.listTimetable("current"),
          api.listHolidays(),
          api.getDaySchedule(todayIso, "current"),
          api.getAttendanceSummary("current"),
          api.getWidgetSummary(todayIso, "current"),
        ]);

        const nextSnapshot: OfflineSnapshot = {
          user: me,
          preferences: prefs,
          courses: coursesRes.items,
          assignments: assignmentsRes.items,
          announcements: announcementsRes.items,
          materials: materialsRes.items,
          notifications: notificationsRes.items,
          unreadCount: notificationsRes.unread_count,
          timetableSlots: timetableRes.items,
          holidays: holidaysRes.items,
          todaySchedule: todayRes,
          attendanceSummary: attendanceRes,
          widgetSummary: widgetRes,
          lastUpdatedAt: new Date().toISOString(),
        };

        setSnapshot(nextSnapshot);
        await saveOfflineSnapshot(nextSnapshot);
        await refreshAllAndroidWidgets(widgetRes);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          await setStoredSessionToken(null);
          await clearOfflineData();
          setHasToken(false);
          setSnapshot(EMPTY_SNAPSHOT);
        }
      } finally {
        if (!options?.silent) setSyncing(false);
      }
    },
    [flushOfflineQueue]
  );

  // Initial hydration (offline-first: immediately load cached snapshot, then refresh in background)
  useEffect(() => {
    let active = true;
    (async () => {
      const [token, cached, queue] = await Promise.all([
        getStoredSessionToken(),
        loadOfflineSnapshot(),
        loadAttendanceQueue(),
      ]);
      if (!active) return;
      setPendingOfflineCount(queue.length);
      if (token) {
        setHasToken(true);
        setSnapshot(cached);
        setBootstrapping(false);
        void refreshAll({ silent: Boolean(cached.user) });
        void registerForMobilePushNotifications();
      } else {
        setHasToken(false);
        setBootstrapping(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshAll]);

  // Monitor connectivity and auto-flush queued offline attendance taps when back online
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const connected = Boolean(state.isConnected && state.isInternetReachable !== false);
      const wasOffline = !isOnlineRef.current;
      setIsOnline(connected);
      if (connected && wasOffline && hasToken) {
        void refreshAll({ silent: true });
      }
    });
    return () => unsubscribe();
  }, [hasToken, refreshAll]);

  // Refresh when returning to foreground
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      if (nextState === "active" && hasToken && isOnlineRef.current) {
        void refreshAll({ silent: true });
      }
    });
    return () => sub.remove();
  }, [hasToken, refreshAll]);

  // Automatic 30-minute background refresh while app is open
  useEffect(() => {
    if (!hasToken) return;
    const intervalId = setInterval(() => {
      if (isOnlineRef.current) {
        void refreshAll({ silent: true });
      }
    }, 30 * 60 * 1000);
    return () => clearInterval(intervalId);
  }, [hasToken, refreshAll]);

  const completeMobileLogin = useCallback(
    async (token: string) => {
      await setStoredSessionToken(token);
      setHasToken(true);
      await refreshAll();
      void registerForMobilePushNotifications();
    },
    [refreshAll]
  );

  const logout = useCallback(async () => {
    try {
      await unregisterMobilePushNotifications();
      await api.logout();
    } catch {
      // ignore network error on logout
    }
    await setStoredSessionToken(null);
    await clearOfflineData();
    setHasToken(false);
    setPendingOfflineCount(0);
    setSnapshot(EMPTY_SNAPSHOT);
    await refreshAllAndroidWidgets(null);
  }, []);

  const triggerRemoteSync = useCallback(async (): Promise<string> => {
    setSyncing(true);
    try {
      const stats = await api.triggerSync();
      await refreshAll({ silent: true });
      return `Synced ${stats.courses} courses · ${stats.new_assignments} new deadlines`;
    } finally {
      setSyncing(false);
    }
  }, [refreshAll]);

  const markAttendance = useCallback(
    async (
      classDate: string,
      session: ScheduleSession,
      status: AttendanceStatus | null
    ): Promise<{ queuedOffline: boolean }> => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      // Optimistic local update for instant responsiveness & offline mode
      commitSnapshot((prev) => {
        const updatedToday =
          prev.todaySchedule && prev.todaySchedule.date === classDate
            ? {
                ...prev.todaySchedule,
                sessions: prev.todaySchedule.sessions.map((s) =>
                  s.session_key === session.session_key
                    ? { ...s, attendance_status: status }
                    : s
                ),
              }
            : prev.todaySchedule;
        const updatedWidget = applyAttendanceToWidgetSummary(
          prev.widgetSummary,
          session.session_key,
          status
        );
        return {
          ...prev,
          todaySchedule: updatedToday,
          widgetSummary: updatedWidget,
        };
      });

      const optimisticWidget = applyAttendanceToWidgetSummary(
        snapshotRef.current.widgetSummary,
        session.session_key,
        status
      );
      void refreshAllAndroidWidgets(optimisticWidget);

      try {
        await api.upsertAttendance({
          class_date: classDate,
          timetable_slot_id: session.timetable_slot_id,
          extra_class_id: session.extra_class_id,
          status,
        });
        const [todayRes, attendanceRes, widgetRes] = await Promise.all([
          api.getDaySchedule(toLocalIso(), "current"),
          api.getAttendanceSummary("current"),
          api.getWidgetSummary(toLocalIso(), "current"),
        ]);
        commitSnapshot((prev) => ({
          ...prev,
          todaySchedule: todayRes,
          attendanceSummary: attendanceRes,
          widgetSummary: widgetRes,
          lastUpdatedAt: new Date().toISOString(),
        }));
        await refreshAllAndroidWidgets(widgetRes);
        return { queuedOffline: false };
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        const nextQueue = await enqueueAttendanceAction({
          session_key: session.session_key,
          class_date: classDate,
          timetable_slot_id: session.timetable_slot_id,
          extra_class_id: session.extra_class_id,
          status,
        });
        setPendingOfflineCount(nextQueue.length);
        return { queuedOffline: true };
      }
    },
    [commitSnapshot]
  );

  const createManualTask = useCallback(
    async (payload: {
      title: string;
      course_id?: number | null;
      work_type: ManualWorkType;
      due_at?: string | null;
      has_due_time?: boolean;
      description?: string | null;
    }) => {
      await api.createManualAssignment(payload);
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const toggleAssignmentDone = useCallback(
    async (assignmentId: number, isDone: boolean) => {
      void Haptics.selectionAsync();
      await api.updateAssignment(assignmentId, { is_done: isDone });
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const deleteManualTask = useCallback(
    async (assignmentId: number) => {
      await api.deleteManualAssignment(assignmentId);
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const addTimetableSlot = useCallback(
    async (payload: {
      course_id: number;
      day_of_week: number;
      start_time: string;
      duration_hours: 1 | 2;
      class_type: ClassType;
      room?: string | null;
    }) => {
      await api.createTimetableSlot(payload);
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const removeTimetableSlot = useCallback(
    async (slotId: number) => {
      await api.deleteTimetableSlot(slotId);
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const addExtraClass = useCallback(
    async (payload: {
      course_id: number;
      class_date: string;
      start_time: string;
      duration_hours: 1 | 2;
      class_type: ClassType;
      room?: string | null;
      note?: string | null;
    }) => {
      await api.createExtraClass(payload);
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const addHoliday = useCallback(
    async (payload: { start_date: string; end_date?: string | null; name: string }) => {
      await api.createHoliday({ ...payload, source: "manual" });
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const removeHoliday = useCallback(
    async (holidayId: number) => {
      await api.deleteHoliday(holidayId);
      await refreshAll({ silent: true });
    },
    [refreshAll]
  );

  const markNotificationRead = useCallback(
    async (id: number) => {
      const res = await api.markNotificationRead(id, "current");
      commitSnapshot((prev) => ({
        ...prev,
        unreadCount: res.unread_count,
        notifications: prev.notifications.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
      }));
    },
    [commitSnapshot]
  );

  const markAllNotificationsRead = useCallback(async () => {
    const res = await api.markAllNotificationsRead("current");
    commitSnapshot((prev) => ({
      ...prev,
      unreadCount: res.unread_count,
      notifications: prev.notifications.map((n) => ({ ...n, is_read: true })),
    }));
  }, [commitSnapshot]);

  const updatePreferences = useCallback(
    async (patch: Partial<UserPreferences>) => {
      const updated = await api.updatePreferences(patch);
      commitSnapshot((prev) => ({ ...prev, preferences: updated }));
      if ("current_semester" in patch) {
        await refreshAll({ silent: true });
      }
    },
    [commitSnapshot, refreshAll]
  );

  const value = useMemo<ClassHelperContextValue>(
    () => ({
      bootstrapping,
      isAuthenticated: hasToken,
      isOnline,
      syncing,
      pendingOfflineCount,
      lastUpdatedAt: snapshot.lastUpdatedAt,
      user: snapshot.user,
      courses: snapshot.courses,
      assignments: snapshot.assignments,
      announcements: snapshot.announcements,
      materials: snapshot.materials,
      notifications: snapshot.notifications,
      unreadCount: snapshot.unreadCount,
      preferences: snapshot.preferences,
      timetableSlots: snapshot.timetableSlots,
      holidays: snapshot.holidays,
      todaySchedule: snapshot.todaySchedule,
      attendanceSummary: snapshot.attendanceSummary,
      widgetSummary: snapshot.widgetSummary,
      completeMobileLogin,
      logout,
      refreshAll,
      triggerRemoteSync,
      markAttendance,
      createManualTask,
      toggleAssignmentDone,
      deleteManualTask,
      addTimetableSlot,
      removeTimetableSlot,
      addExtraClass,
      addHoliday,
      removeHoliday,
      markNotificationRead,
      markAllNotificationsRead,
      updatePreferences,
      flushOfflineQueue,
    }),
    [
      bootstrapping,
      hasToken,
      isOnline,
      syncing,
      pendingOfflineCount,
      snapshot,
      completeMobileLogin,
      logout,
      refreshAll,
      triggerRemoteSync,
      markAttendance,
      createManualTask,
      toggleAssignmentDone,
      deleteManualTask,
      addTimetableSlot,
      removeTimetableSlot,
      addExtraClass,
      addHoliday,
      removeHoliday,
      markNotificationRead,
      markAllNotificationsRead,
      updatePreferences,
      flushOfflineQueue,
    ]
  );

  return <ClassHelperContext.Provider value={value}>{children}</ClassHelperContext.Provider>;
}

export function useClassHelper(): ClassHelperContextValue {
  const ctx = useContext(ClassHelperContext);
  if (!ctx) {
    throw new Error("useClassHelper must be used inside ClassHelperProvider");
  }
  return ctx;
}
