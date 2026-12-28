import * as Haptics from "expo-haptics";
import { useLocalSearchParams } from "expo-router";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  MapPin,
  MinusCircle,
  Plus,
  RefreshCw,
  Sun,
  X,
} from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Easing,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import { api } from "../../src/api/client";
import type {
  AttendanceStatus,
  ManualWorkType,
  ScheduleRangeResponse,
  ScheduleSession,
} from "../../src/api/types";
import { OfflineStatusBar } from "../../src/components/OfflineStatusBar";
import { useClassHelper } from "../../src/context/ClassHelperContext";
import { Colors, getCourseColor, Radius } from "../../src/theme/tokens";
import {
  abbreviateCourse,
  addDays,
  assignmentDueDateIso,
  formatClock,
  formatCompactClock,
  formatMonthYear,
  formatShortDate,
  formatShortMonthDay,
  mondayOfWeek,
  parseLocalIso,
  toLocalIso,
  weekdayMonZero,
} from "../../src/utils/time";

type CalendarMode = "week" | "month";

const WEEKDAY_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WORK_TYPES: Array<{ id: ManualWorkType; label: string }> = [
  { id: "EXAM", label: "Exam" },
  { id: "QUIZ", label: "Quiz" },
  { id: "LAB", label: "Lab" },
  { id: "VIVA", label: "Viva" },
  { id: "ASSIGNMENT", label: "Task" },
  { id: "PERSONAL", label: "Personal" },
];

export default function CalendarScreen() {
  const params = useLocalSearchParams<{ date?: string }>();
  const {
    assignments,
    courses,
    timetableSlots,
    holidays,
    todaySchedule,
    syncing,
    isOnline,
    refreshAll,
    markAttendance,
    createManualTask,
    toggleAssignmentDone,
  } = useClassHelper();

  const todayIso = toLocalIso();
  const [mode, setMode] = useState<CalendarMode>("week");
  const [cursorIso, setCursorIso] = useState(todayIso);
  const [selectedDate, setSelectedDate] = useState(todayIso);
  const [rangeData, setRangeData] = useState<ScheduleRangeResponse | null>(null);

  // GPU-accelerated slide + fade animation values for week/month transitions & swipes
  const slideX = useRef(new Animated.Value(0)).current;
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const isAnimatingRef = useRef(false);

  // Quick-add modal
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState<ManualWorkType>("EXAM");
  const [newCourseId, setNewCourseId] = useState<number | null>(null);
  const [newTime, setNewTime] = useState("10:00");
  const [savingTask, setSavingTask] = useState(false);

  useEffect(() => {
    if (typeof params.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
      setSelectedDate(params.date);
      setCursorIso(params.date);
    }
  }, [params.date]);

  const { visibleDays, rangeStart, rangeEnd, headingLabel } = useMemo(() => {
    if (mode === "week") {
      const mon = mondayOfWeek(cursorIso);
      const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
      return {
        visibleDays: days,
        rangeStart: days[0],
        rangeEnd: days[6],
        headingLabel: `${formatShortMonthDay(days[0])} – ${formatShortMonthDay(days[6])}`,
      };
    }
    const cursor = parseLocalIso(cursorIso);
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1, 12);
    const gridStart = mondayOfWeek(toLocalIso(first));
    const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
    const trimmed =
      parseLocalIso(days[35]).getMonth() !== cursor.getMonth() ? days.slice(0, 35) : days;
    return {
      visibleDays: trimmed,
      rangeStart: trimmed[0],
      rangeEnd: trimmed[trimmed.length - 1],
      headingLabel: formatMonthYear(toLocalIso(first)),
    };
  }, [cursorIso, mode]);

  useEffect(() => {
    if (!isOnline) return;
    let active = true;
    api
      .getScheduleRange(rangeStart, rangeEnd, "current")
      .then((res) => {
        if (active) setRangeData(res);
      })
      .catch(() => {
        // offline / transient error
      });
    return () => {
      active = false;
    };
  }, [rangeStart, rangeEnd, isOnline, timetableSlots.length]);

  const holidayMap = useMemo(() => {
    const map: Record<string, (typeof holidays)[number]> = {};
    for (const h of holidays) map[h.date] = h;
    return map;
  }, [holidays]);

  const deadlinesByDate = useMemo(() => {
    const map: Record<string, typeof assignments> = {};
    for (const a of assignments) {
      const iso = assignmentDueDateIso(a.due_at);
      if (!iso) continue;
      if (!map[iso]) map[iso] = [];
      map[iso].push(a);
    }
    return map;
  }, [assignments]);

  const classesForDate = (iso: string): ScheduleSession[] => {
    const hol = holidayMap[iso] ?? null;
    const dow = weekdayMonZero(iso);
    const attLookup = rangeData?.attendance ?? {};
    const todayAtt: Record<string, AttendanceStatus | null> = {};
    if (todaySchedule?.date === iso) {
      for (const s of todaySchedule.sessions) {
        todayAtt[s.session_key] = s.attendance_status;
      }
    }

    const regular: ScheduleSession[] = hol
      ? []
      : timetableSlots
          .filter((slot) => slot.day_of_week === dow)
          .map((slot) => {
            const skey = `slot:${slot.id}:${iso}`;
            return {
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
              is_holiday_skipped: false,
              attendance_status:
                skey in todayAtt ? todayAtt[skey] : (attLookup[skey] ?? null),
            };
          });

    const extras: ScheduleSession[] = (rangeData?.extra_classes ?? [])
      .filter((e) => e.class_date === iso)
      .map((e) => ({
        ...e,
        attendance_status:
          e.session_key in todayAtt
            ? todayAtt[e.session_key]
            : (attLookup[e.session_key] ?? e.attendance_status ?? null),
      }));

    return [...regular, ...extras].sort((a, b) => a.start_time.localeCompare(b.start_time));
  };

  const crunchDays = useMemo(() => {
    return visibleDays.filter((iso) => {
      const pending = (deadlinesByDate[iso] ?? []).filter(
        (a) => a.derived_status !== "turned_in" && a.derived_status !== "graded"
      );
      return pending.length >= 2;
    });
  }, [visibleDays, deadlinesByDate]);

  const selectedHoliday = holidayMap[selectedDate] ?? null;
  const selectedClasses = classesForDate(selectedDate);
  const selectedDeadlines = deadlinesByDate[selectedDate] ?? [];

  const animateCalendarChange = useCallback(
    (direction: -1 | 1, applyChange: () => void) => {
      if (isAnimatingRef.current) return;
      isAnimatingRef.current = true;
      void Haptics.selectionAsync();

      const exitX = direction === 1 ? -44 : 44;
      const enterX = direction === 1 ? 44 : -44;

      Animated.parallel([
        Animated.timing(slideX, {
          toValue: exitX,
          duration: 115,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(fadeAnim, {
          toValue: 0.2,
          duration: 115,
          useNativeDriver: true,
        }),
      ]).start(() => {
        applyChange();
        slideX.setValue(enterX);
        Animated.parallel([
          Animated.spring(slideX, {
            toValue: 0,
            tension: 110,
            friction: 14,
            useNativeDriver: true,
          }),
          Animated.timing(fadeAnim, {
            toValue: 1,
            duration: 180,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
        ]).start(() => {
          isAnimatingRef.current = false;
        });
      });
    },
    [slideX, fadeAnim]
  );

  const handleModeChange = useCallback(
    (nextMode: CalendarMode) => {
      if (nextMode === mode) return;
      void Haptics.selectionAsync();
      Animated.timing(fadeAnim, {
        toValue: 0.25,
        duration: 95,
        useNativeDriver: true,
      }).start(() => {
        setMode(nextMode);
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 170,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }).start();
      });
    },
    [mode, fadeAnim]
  );

  const handleStep = useCallback(
    (dir: -1 | 1) => {
      animateCalendarChange(dir, () => {
        if (mode === "week") {
          setCursorIso((prev) => {
            const next = addDays(prev, dir * 7);
            setSelectedDate(next);
            return next;
          });
        } else {
          setCursorIso((prev) => {
            const d = parseLocalIso(prev);
            d.setMonth(d.getMonth() + dir);
            return toLocalIso(d);
          });
        }
      });
    },
    [mode, animateCalendarChange]
  );

  const handleJumpToday = useCallback(() => {
    if (cursorIso === todayIso && selectedDate === todayIso) return;
    const dir: -1 | 1 = cursorIso < todayIso ? 1 : -1;
    animateCalendarChange(dir, () => {
      setCursorIso(todayIso);
      setSelectedDate(todayIso);
    });
  }, [cursorIso, selectedDate, todayIso, animateCalendarChange]);

  const calendarSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .activeOffsetX([-18, 18])
        .failOffsetY([-12, 12])
        .onUpdate((e) => {
          if (isAnimatingRef.current) return;
          const clamped = Math.max(-68, Math.min(68, e.translationX * 0.55));
          slideX.setValue(clamped);
        })
        .onEnd((e) => {
          if (isAnimatingRef.current) return;
          if (e.translationX < -42 || e.velocityX < -450) {
            handleStep(1);
          } else if (e.translationX > 42 || e.velocityX > 450) {
            handleStep(-1);
          } else {
            Animated.spring(slideX, {
              toValue: 0,
              tension: 120,
              friction: 14,
              useNativeDriver: true,
            }).start();
          }
        }),
    [handleStep, slideX]
  );

  const handleAttendanceTap = async (
    session: ScheduleSession,
    target: AttendanceStatus
  ) => {
    const nextStatus = session.attendance_status === target ? null : target;
    try {
      const res = await markAttendance(selectedDate, session, nextStatus);
      setRangeData((prev) =>
        prev
          ? {
              ...prev,
              attendance: {
                ...prev.attendance,
                ...(nextStatus
                  ? { [session.session_key]: nextStatus }
                  : {}),
              },
            }
          : prev
      );
      if (res.queuedOffline) {
        Alert.alert("Saved Offline", "Attendance logged locally and will sync once online.");
      }
    } catch (err) {
      Alert.alert(
        "Could not save attendance",
        err instanceof Error ? err.message : "Please try again."
      );
    }
  };

  const handleCreateTask = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setSavingTask(true);
    try {
      const dueIso = `${selectedDate}T${/^\d{2}:\d{2}$/.test(newTime) ? newTime : "10:00"}:00`;
      await createManualTask({
        title,
        course_id: newCourseId,
        work_type: newType,
        due_at: new Date(dueIso).toISOString(),
        has_due_time: true,
      });
      setNewTitle("");
      setShowAdd(false);
    } catch (err) {
      Alert.alert(
        "Could not add task",
        err instanceof Error ? err.message : "Please check your connection."
      );
    } finally {
      setSavingTask(false);
    }
  };

  const academicCourses = useMemo(
    () => courses.filter((c) => c.source !== "manual"),
    [courses]
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Calendar</Text>
          <Text style={styles.subtitle}>{headingLabel}</Text>
        </View>
        <View style={styles.headerActions}>
          <View style={styles.modeSwitch}>
            <Pressable
              style={[styles.modePill, mode === "week" && styles.modePillActive]}
              onPress={() => handleModeChange("week")}
            >
              <Text style={[styles.modeText, mode === "week" && styles.modeTextActive]}>
                Week
              </Text>
            </Pressable>
            <Pressable
              style={[styles.modePill, mode === "month" && styles.modePillActive]}
              onPress={() => handleModeChange("month")}
            >
              <Text style={[styles.modeText, mode === "month" && styles.modeTextActive]}>
                Month
              </Text>
            </Pressable>
          </View>
          <Pressable
            style={styles.iconBtn}
            onPress={() => void refreshAll()}
            disabled={syncing}
          >
            <RefreshCw size={16} color={Colors.accent} />
          </Pressable>
        </View>
      </View>

      <OfflineStatusBar />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={syncing}
            onRefresh={() => void refreshAll()}
            tintColor={Colors.accent}
          />
        }
      >
        {/* Navigation Strip */}
        <View style={styles.navBar}>
          <Pressable style={styles.navBtn} onPress={() => handleStep(-1)}>
            <ChevronLeft size={18} color={Colors.inkPrimary} />
          </Pressable>
          <Pressable style={styles.todayChip} onPress={handleJumpToday}>
            <Text style={styles.todayChipText}>Jump to Today</Text>
          </Pressable>
          <Pressable style={styles.navBtn} onPress={() => handleStep(1)}>
            <ChevronRight size={18} color={Colors.inkPrimary} />
          </Pressable>
        </View>

        {/* Crunch Banner */}
        {crunchDays.length > 0 ? (
          <View style={styles.crunchBanner}>
            <AlertTriangle size={15} color={Colors.warn} />
            <Text style={styles.crunchText}>
              Crunch alert: {crunchDays.map((d) => formatShortMonthDay(d)).join(", ")} (2+ pending
              deadlines)
            </Text>
          </View>
        ) : null}

        {/* Weekday Headers + Swipeable Animated Calendar Grid */}
        <View style={styles.weekHeaderRow}>
          {WEEKDAY_HEADERS.map((label) => (
            <Text key={label} style={styles.weekHeaderCell}>
              {label}
            </Text>
          ))}
        </View>

        <GestureDetector gesture={calendarSwipeGesture}>
          <Animated.View
            style={{
              opacity: fadeAnim,
              transform: [{ translateX: slideX }],
            }}
          >
            {mode === "week" ? (
              <View style={styles.weekStrip}>
                {visibleDays.map((iso) => {
                  const dayClasses = classesForDate(iso);
                  const dayDeadlines = (deadlinesByDate[iso] ?? []).filter(
                    (a) => a.derived_status !== "turned_in" && a.derived_status !== "graded"
                  );
                  const hol = holidayMap[iso];
                  const isSelected = iso === selectedDate;
                  const isToday = iso === todayIso;
                  const dayNum = parseLocalIso(iso).getDate();
                  return (
                    <Pressable
                      key={iso}
                      style={[
                        styles.weekCol,
                        isToday && styles.weekColToday,
                        isSelected && styles.weekColSelected,
                      ]}
                      onPress={() => setSelectedDate(iso)}
                    >
                      <Text
                        style={[
                          styles.weekDayNum,
                          isToday && styles.weekDayNumToday,
                        ]}
                      >
                        {dayNum}
                      </Text>
                      {hol ? (
                        <View style={styles.weekHolidayPill}>
                          <Text numberOfLines={1} style={styles.weekHolidayText}>
                            Hol
                          </Text>
                        </View>
                      ) : null}
                      {dayDeadlines.slice(0, 2).map((dl) => (
                        <View
                          key={dl.id}
                          style={[
                            styles.weekDeadlinePill,
                            dl.derived_status === "missing" && styles.weekDeadlineUrgent,
                          ]}
                        >
                          <Text numberOfLines={1} style={styles.weekDeadlineText}>
                            {dl.title}
                          </Text>
                        </View>
                      ))}
                      {dayClasses.slice(0, 3).map((cls) => (
                        <View
                          key={cls.session_key}
                          style={[
                            styles.weekClassPill,
                            { borderLeftColor: getCourseColor(cls.course_color_index) },
                          ]}
                        >
                          <Text numberOfLines={1} style={styles.weekClassText}>
                            {formatCompactClock(cls.start_time)}{" "}
                            {abbreviateCourse(cls.course_name, 5)}
                          </Text>
                        </View>
                      ))}
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <View style={styles.monthGrid}>
                {visibleDays.map((iso) => {
                  const d = parseLocalIso(iso);
                  const cursorMonth = parseLocalIso(cursorIso).getMonth();
                  const inMonth = d.getMonth() === cursorMonth;
                  const dayClasses = classesForDate(iso);
                  const dayDeadlines = (deadlinesByDate[iso] ?? []).filter(
                    (a) => a.derived_status !== "turned_in" && a.derived_status !== "graded"
                  );
                  const hol = holidayMap[iso];
                  const isSelected = iso === selectedDate;
                  const isToday = iso === todayIso;
                  return (
                    <Pressable
                      key={iso}
                      style={[
                        styles.monthCell,
                        !inMonth && styles.monthCellDim,
                        isToday && styles.monthCellToday,
                        isSelected && styles.monthCellSelected,
                      ]}
                      onPress={() => setSelectedDate(iso)}
                    >
                      <Text
                        style={[
                          styles.monthDayNum,
                          isToday && styles.weekDayNumToday,
                          !inMonth && styles.monthDayNumDim,
                        ]}
                      >
                        {d.getDate()}
                      </Text>
                      <View style={styles.dotRow}>
                        {hol ? <View style={[styles.dot, { backgroundColor: Colors.warn }]} /> : null}
                        {dayDeadlines.length > 0 ? (
                          <View style={[styles.dot, { backgroundColor: Colors.danger }]} />
                        ) : null}
                        {dayClasses.length > 0 ? (
                          <View style={[styles.dot, { backgroundColor: Colors.accent }]} />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </Animated.View>
        </GestureDetector>

        {/* Selected Day Inspector */}
        <View style={styles.inspectorCard}>
          <View style={styles.inspectorHeader}>
            <View>
              <Text style={styles.inspectorDate}>{formatShortDate(selectedDate)}</Text>
              <Text style={styles.inspectorSub}>
                {selectedClasses.length} class{selectedClasses.length === 1 ? "" : "es"} ·{" "}
                {selectedDeadlines.length} deadline{selectedDeadlines.length === 1 ? "" : "s"}
              </Text>
            </View>
            <Pressable style={styles.addBtn} onPress={() => setShowAdd(true)}>
              <Plus size={14} color={Colors.white} />
              <Text style={styles.addBtnText}>Add Task</Text>
            </Pressable>
          </View>

          {selectedHoliday ? (
            <View style={styles.holidayBanner}>
              <Sun size={15} color={Colors.warn} />
              <Text style={styles.holidayBannerText}>
                Holiday: {selectedHoliday.name} (regular classes skipped)
              </Text>
            </View>
          ) : null}

          {/* Day Deadlines */}
          {selectedDeadlines.length > 0 ? (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionLabel}>DEADLINES & EXAMS</Text>
              {selectedDeadlines.map((a) => {
                const isDone =
                  a.derived_status === "turned_in" || a.derived_status === "graded";
                return (
                  <Pressable
                    key={a.id}
                    style={styles.deadlineRow}
                    onPress={() => void toggleAssignmentDone(a.id, !isDone)}
                  >
                    <View
                      style={[
                        styles.checkCircle,
                        isDone && styles.checkCircleDone,
                      ]}
                    >
                      {isDone ? <Check size={12} color={Colors.white} /> : null}
                    </View>
                    <View style={styles.rowBody}>
                      <Text
                        style={[styles.rowTitle, isDone && styles.rowTitleDone]}
                        numberOfLines={1}
                      >
                        {a.title}
                      </Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {a.course_name} · {a.work_type}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {/* Day Classes with 1-tap attendance */}
          <View style={styles.sectionBlock}>
            <Text style={styles.sectionLabel}>SCHEDULED CLASSES</Text>
            {selectedClasses.length === 0 ? (
              <Text style={styles.emptyText}>No classes scheduled for this day.</Text>
            ) : (
              selectedClasses.map((cls) => (
                <View
                  key={cls.session_key}
                  style={[
                    styles.classRow,
                    { borderLeftColor: getCourseColor(cls.course_color_index) },
                  ]}
                >
                  <View style={styles.rowBody}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {cls.course_name}
                    </Text>
                    <View style={styles.classMetaRow}>
                      <Text style={styles.rowMeta}>
                        {formatClock(cls.start_time)}–{formatClock(cls.end_time)}
                      </Text>
                      {cls.room ? (
                        <View style={styles.roomBadge}>
                          <MapPin size={10} color={Colors.inkSecondary} />
                          <Text style={styles.rowMeta}>{cls.room}</Text>
                        </View>
                      ) : null}
                    </View>
                  </View>

                  <View style={styles.attActions}>
                    <Pressable
                      style={[
                        styles.attPill,
                        cls.attendance_status === "present" && styles.attPillPresent,
                      ]}
                      onPress={() => void handleAttendanceTap(cls, "present")}
                    >
                      <Check
                        size={14}
                        color={
                          cls.attendance_status === "present"
                            ? Colors.white
                            : Colors.accent
                        }
                      />
                    </Pressable>
                    <Pressable
                      style={[
                        styles.attPill,
                        styles.attPillAbsentBase,
                        cls.attendance_status === "absent" && styles.attPillAbsent,
                      ]}
                      onPress={() => void handleAttendanceTap(cls, "absent")}
                    >
                      <X
                        size={14}
                        color={
                          cls.attendance_status === "absent"
                            ? Colors.white
                            : Colors.danger
                        }
                      />
                    </Pressable>
                    <Pressable
                      style={[
                        styles.attPill,
                        styles.attPillCancelBase,
                        cls.attendance_status === "cancelled" && styles.attPillCancel,
                      ]}
                      onPress={() => void handleAttendanceTap(cls, "cancelled")}
                    >
                      <MinusCircle
                        size={14}
                        color={
                          cls.attendance_status === "cancelled"
                            ? Colors.white
                            : Colors.inkSecondary
                        }
                      />
                    </Pressable>
                  </View>
                </View>
              ))
            )}
          </View>
        </View>
      </ScrollView>

      {/* Quick-Add Manual Task Modal */}
      <Modal visible={showAdd} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add for {formatShortDate(selectedDate)}</Text>
              <Pressable onPress={() => setShowAdd(false)}>
                <X size={20} color={Colors.inkSecondary} />
              </Pressable>
            </View>

            <View style={styles.typeChipRow}>
              {WORK_TYPES.map((t) => (
                <Pressable
                  key={t.id}
                  style={[styles.typeChip, newType === t.id && styles.typeChipActive]}
                  onPress={() => setNewType(t.id)}
                >
                  <Text
                    style={[
                      styles.typeChipText,
                      newType === t.id && styles.typeChipTextActive,
                    ]}
                  >
                    {t.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            <TextInput
              style={styles.input}
              placeholder="Title (e.g., OS Mid-Sem Exam)"
              placeholderTextColor={Colors.inkMuted}
              value={newTitle}
              onChangeText={setNewTitle}
            />

            <TextInput
              style={styles.input}
              placeholder="Time HH:MM (e.g., 10:00)"
              placeholderTextColor={Colors.inkMuted}
              value={newTime}
              onChangeText={setNewTime}
            />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.coursePicker}>
              <Pressable
                style={[styles.courseChip, newCourseId === null && styles.courseChipActive]}
                onPress={() => setNewCourseId(null)}
              >
                <Text
                  style={[
                    styles.courseChipText,
                    newCourseId === null && styles.courseChipTextActive,
                  ]}
                >
                  General
                </Text>
              </Pressable>
              {academicCourses.map((c) => (
                <Pressable
                  key={c.id}
                  style={[styles.courseChip, newCourseId === c.id && styles.courseChipActive]}
                  onPress={() => setNewCourseId(c.id)}
                >
                  <Text
                    style={[
                      styles.courseChipText,
                      newCourseId === c.id && styles.courseChipTextActive,
                    ]}
                  >
                    {abbreviateCourse(c.name, 16)}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <Pressable
              style={[styles.saveBtn, savingTask && { opacity: 0.6 }]}
              onPress={() => void handleCreateTask()}
              disabled={savingTask}
            >
              <Text style={styles.saveBtnText}>
                {savingTask ? "Saving…" : "Save to Calendar"}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bgCanvas },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
  },
  title: { fontSize: 24, fontWeight: "800", color: Colors.inkPrimary },
  subtitle: { fontSize: 12, color: Colors.inkSecondary },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  modeSwitch: {
    flexDirection: "row",
    backgroundColor: Colors.bgRail,
    borderRadius: Radius.pill,
    padding: 3,
  },
  modePill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radius.pill },
  modePillActive: { backgroundColor: Colors.bgSheet },
  modeText: { fontSize: 12, fontWeight: "600", color: Colors.inkSecondary },
  modeTextActive: { color: Colors.accent, fontWeight: "700" },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: Colors.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: { paddingHorizontal: 16, paddingBottom: 32, paddingTop: 6 },
  navBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  navBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: Colors.bgSheet,
    borderWidth: 1,
    borderColor: Colors.hairline,
    alignItems: "center",
    justifyContent: "center",
  },
  todayChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    backgroundColor: Colors.bgSheet,
    borderWidth: 1,
    borderColor: Colors.hairline,
  },
  todayChipText: { fontSize: 12, fontWeight: "700", color: Colors.accent },
  crunchBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: Colors.warnTint,
    borderColor: "#FCD34D",
    borderWidth: 1,
    borderRadius: Radius.md,
    padding: 10,
    marginBottom: 10,
  },
  crunchText: { flex: 1, fontSize: 12, fontWeight: "600", color: Colors.warn },
  weekHeaderRow: { flexDirection: "row", marginBottom: 6 },
  weekHeaderCell: {
    flex: 1,
    textAlign: "center",
    fontSize: 11,
    fontWeight: "700",
    color: Colors.inkSecondary,
  },
  weekStrip: {
    flexDirection: "row",
    gap: 4,
    marginBottom: 14,
  },
  weekCol: {
    flex: 1,
    minHeight: 132,
    backgroundColor: Colors.bgSheet,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 4,
    gap: 3,
  },
  weekColToday: { backgroundColor: Colors.accentTint },
  weekColSelected: { borderColor: Colors.accent, borderWidth: 2 },
  weekDayNum: {
    fontSize: 12,
    fontWeight: "700",
    color: Colors.inkPrimary,
    textAlign: "center",
    marginBottom: 2,
  },
  weekDayNumToday: { color: Colors.accent },
  weekHolidayPill: {
    backgroundColor: Colors.warnTint,
    borderRadius: 4,
    paddingHorizontal: 3,
    paddingVertical: 1,
  },
  weekHolidayText: { fontSize: 9, fontWeight: "700", color: Colors.warn, textAlign: "center" },
  weekDeadlinePill: {
    backgroundColor: Colors.warnTint,
    borderLeftWidth: 2,
    borderLeftColor: Colors.warn,
    borderRadius: 3,
    paddingHorizontal: 2,
    paddingVertical: 1,
  },
  weekDeadlineUrgent: { backgroundColor: Colors.dangerTint, borderLeftColor: Colors.danger },
  weekDeadlineText: { fontSize: 8, fontWeight: "700", color: Colors.inkPrimary },
  weekClassPill: {
    backgroundColor: Colors.bgCanvas,
    borderLeftWidth: 2,
    borderRadius: 3,
    paddingHorizontal: 2,
    paddingVertical: 1,
  },
  weekClassText: { fontSize: 8, color: Colors.inkSecondary },
  monthGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    overflow: "hidden",
    marginBottom: 14,
  },
  monthCell: {
    width: "14.2857%",
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRightWidth: 0.5,
    borderBottomWidth: 0.5,
    borderColor: Colors.hairline,
    gap: 4,
  },
  monthCellDim: { backgroundColor: "#F3F5F2" },
  monthCellToday: { backgroundColor: Colors.accentTint },
  monthCellSelected: { borderWidth: 1.5, borderColor: Colors.accent },
  monthDayNum: { fontSize: 12, fontWeight: "700", color: Colors.inkPrimary },
  monthDayNumDim: { color: Colors.inkMuted },
  dotRow: { flexDirection: "row", gap: 3, height: 6 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  inspectorCard: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 14,
    gap: 12,
  },
  inspectorHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  inspectorDate: { fontSize: 17, fontWeight: "800", color: Colors.inkPrimary },
  inspectorSub: { fontSize: 12, color: Colors.inkSecondary },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: Colors.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Radius.pill,
  },
  addBtnText: { fontSize: 12, fontWeight: "700", color: Colors.white },
  holidayBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: Colors.warnTint,
    padding: 10,
    borderRadius: Radius.sm,
  },
  holidayBannerText: { fontSize: 12, fontWeight: "600", color: Colors.warn, flex: 1 },
  sectionBlock: { gap: 8 },
  sectionLabel: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.8,
    color: Colors.inkSecondary,
  },
  emptyText: { fontSize: 13, color: Colors.inkMuted },
  deadlineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    backgroundColor: Colors.bgCanvas,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
  },
  checkCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: Colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  checkCircleDone: { backgroundColor: Colors.accent },
  classRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 10,
    backgroundColor: Colors.bgCanvas,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    borderLeftWidth: 4,
    gap: 8,
  },
  rowBody: { flex: 1 },
  rowTitle: { fontSize: 14, fontWeight: "700", color: Colors.inkPrimary },
  rowTitleDone: { textDecorationLine: "line-through", color: Colors.inkMuted },
  rowMeta: { fontSize: 12, color: Colors.inkSecondary },
  classMetaRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
  roomBadge: { flexDirection: "row", alignItems: "center", gap: 3 },
  attActions: { flexDirection: "row", gap: 6 },
  attPill: {
    width: 32,
    height: 32,
    borderRadius: 9,
    backgroundColor: Colors.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  attPillPresent: { backgroundColor: Colors.accent },
  attPillAbsentBase: { backgroundColor: Colors.dangerTint },
  attPillAbsent: { backgroundColor: Colors.danger },
  attPillCancelBase: { backgroundColor: Colors.bgRail },
  attPillCancel: { backgroundColor: Colors.inkSecondary },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(20, 33, 29, 0.45)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: Colors.bgSheet,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    gap: 12,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  modalTitle: { fontSize: 17, fontWeight: "800", color: Colors.inkPrimary },
  typeChipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  typeChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: Colors.bgRail,
  },
  typeChipActive: { backgroundColor: Colors.accent },
  typeChipText: { fontSize: 12, fontWeight: "600", color: Colors.inkSecondary },
  typeChipTextActive: { color: Colors.white },
  input: {
    borderWidth: 1,
    borderColor: Colors.hairline,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: Colors.inkPrimary,
    backgroundColor: Colors.bgCanvas,
  },
  coursePicker: { flexGrow: 0 },
  courseChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Colors.hairline,
    marginRight: 6,
  },
  courseChipActive: { backgroundColor: Colors.accentTint, borderColor: Colors.accent },
  courseChipText: { fontSize: 12, fontWeight: "600", color: Colors.inkSecondary },
  courseChipTextActive: { color: Colors.accent, fontWeight: "700" },
  saveBtn: {
    backgroundColor: Colors.accent,
    borderRadius: Radius.md,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 4,
  },
  saveBtnText: { fontSize: 15, fontWeight: "700", color: Colors.white },
});
