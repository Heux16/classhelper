import * as ImagePicker from "expo-image-picker";
import {
  Camera,
  Check,
  Image as ImageIcon,
  MapPin,
  MinusCircle,
  Plus,
  Sun,
  Trash2,
  X,
} from "lucide-react-native";
import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api } from "../../src/api/client";
import type { AttendanceStatus, ClassType, ScheduleSession } from "../../src/api/types";
import { OfflineStatusBar } from "../../src/components/OfflineStatusBar";
import { useClassHelper } from "../../src/context/ClassHelperContext";
import { Colors, getCourseColor, Radius } from "../../src/theme/tokens";
import { abbreviateCourse, formatClock, toLocalIso } from "../../src/utils/time";

type SubTab = "today" | "timetable" | "holidays";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const VALID_START_TIMES = [
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
];

export default function ScheduleScreen() {
  const {
    courses,
    todaySchedule,
    attendanceSummary,
    timetableSlots,
    holidays,
    syncing,
    refreshAll,
    markAttendance,
    addTimetableSlot,
    removeTimetableSlot,
    addHoliday,
    removeHoliday,
  } = useClassHelper();

  const [subTab, setSubTab] = useState<SubTab>("today");
  const [selectedDay, setSelectedDay] = useState(0);

  // Add timetable slot modal
  const [showSlotModal, setShowSlotModal] = useState(false);
  const [slotCourseId, setSlotCourseId] = useState<number | null>(null);
  const [slotStart, setSlotStart] = useState("09:00");
  const [slotDuration, setSlotDuration] = useState<1 | 2>(1);
  const [slotType, setSlotType] = useState<ClassType>("lecture");
  const [slotRoom, setSlotRoom] = useState("");
  const [savingSlot, setSavingSlot] = useState(false);

  // Add holiday modal + OCR loading
  const [showHolidayModal, setShowHolidayModal] = useState(false);
  const [holName, setHolName] = useState("");
  const [holStart, setHolStart] = useState(() => toLocalIso());
  const [holEnd, setHolEnd] = useState("");
  const [savingHol, setSavingHol] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);

  const academicCourses = useMemo(
    () => courses.filter((c) => c.source !== "manual"),
    [courses]
  );

  const slotsForSelectedDay = useMemo(
    () =>
      timetableSlots
        .filter((s) => s.day_of_week === selectedDay)
        .sort((a, b) => a.start_time.localeCompare(b.start_time)),
    [timetableSlots, selectedDay]
  );

  const handleAttendance = async (session: ScheduleSession, status: AttendanceStatus) => {
    const classDate = todaySchedule?.date || toLocalIso();
    const next = session.attendance_status === status ? null : status;
    try {
      const res = await markAttendance(classDate, session, next);
      if (res.queuedOffline) {
        Alert.alert("Queued Offline", "Saved locally and will sync when internet returns.");
      }
    } catch (err) {
      Alert.alert("Error", err instanceof Error ? err.message : "Could not save attendance.");
    }
  };

  const handleAddSlot = async () => {
    const cid = slotCourseId ?? academicCourses[0]?.id;
    if (!cid) {
      Alert.alert("No courses", "Sync Google Classroom courses first.");
      return;
    }
    setSavingSlot(true);
    try {
      await addTimetableSlot({
        course_id: cid,
        day_of_week: selectedDay,
        start_time: slotStart,
        duration_hours: slotDuration,
        class_type: slotType,
        room: slotRoom.trim() || null,
      });
      setSlotRoom("");
      setShowSlotModal(false);
    } catch (err) {
      Alert.alert("Could not add slot", err instanceof Error ? err.message : "Overlap or invalid time.");
    } finally {
      setSavingSlot(false);
    }
  };

  const handleAddHoliday = async () => {
    if (!holName.trim()) return;
    setSavingHol(true);
    try {
      await addHoliday({
        name: holName.trim(),
        start_date: holStart.trim(),
        end_date: holEnd.trim() || null,
      });
      setHolName("");
      setHolEnd("");
      setShowHolidayModal(false);
    } catch (err) {
      Alert.alert("Could not save holiday", err instanceof Error ? err.message : "Check YYYY-MM-DD.");
    } finally {
      setSavingHol(false);
    }
  };

  const handleScanHolidayImage = async (fromCamera: boolean) => {
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission required", "Allow camera/photos access to scan holiday calendars.");
        return;
      }
      const picked = fromCamera
        ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.75 })
        : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.75 });
      if (picked.canceled || !picked.assets?.[0]?.base64) return;

      const asset = picked.assets[0];
      setOcrLoading(true);
      const res = await api.extractHolidaysFromImage({
        image_base64: asset.base64!,
        mime_type: asset.mimeType || "image/jpeg",
        default_year: new Date().getFullYear(),
        auto_save: true,
      });
      await refreshAll({ silent: true });
      Alert.alert(
        "Holiday OCR Complete",
        `Extracted and saved ${res.saved_count} holiday date${res.saved_count === 1 ? "" : "s"}.`
      );
    } catch (err) {
      Alert.alert(
        "OCR Failed",
        err instanceof Error ? err.message : "Could not extract holidays from image."
      );
    } finally {
      setOcrLoading(false);
    }
  };

  const overall = attendanceSummary?.overall_by_sessions;
  const activeSessions = (todaySchedule?.sessions ?? []).filter((s) => !s.is_holiday_skipped);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>Schedule & 75%</Text>
        <View style={styles.segment}>
          {(["today", "timetable", "holidays"] as SubTab[]).map((tab) => (
            <Pressable
              key={tab}
              style={[styles.segBtn, subTab === tab && styles.segBtnActive]}
              onPress={() => setSubTab(tab)}
            >
              <Text style={[styles.segText, subTab === tab && styles.segTextActive]}>
                {tab === "today" ? "Today & 75%" : tab === "timetable" ? "Timetable" : "Holidays"}
              </Text>
            </Pressable>
          ))}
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
        {subTab === "today" ? (
          <>
            {/* Overall 75% Card */}
            <View style={styles.overallCard}>
              <View>
                <Text style={styles.overallLabel}>OVERALL ATTENDANCE</Text>
                <Text style={styles.overallPct}>
                  {overall?.percentage !== null && overall?.percentage !== undefined
                    ? `${overall.percentage.toFixed(1)}%`
                    : "—"}
                </Text>
                <Text style={styles.overallMeta}>
                  {overall
                    ? `${overall.attended}/${overall.held} classes · ${overall.message}`
                    : "Log today's classes below to start tracking"}
                </Text>
              </View>
            </View>

            {/* Today's Classes */}
            <Text style={styles.sectionHeading}>
              Today{todaySchedule ? ` · ${todaySchedule.day_name}` : ""}
            </Text>
            {todaySchedule?.holiday ? (
              <View style={styles.holidayBox}>
                <Sun size={16} color={Colors.warn} />
                <Text style={styles.holidayBoxText}>
                  Holiday: {todaySchedule.holiday.name} (regular classes skipped)
                </Text>
              </View>
            ) : null}

            {activeSessions.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>No classes scheduled today.</Text>
              </View>
            ) : (
              activeSessions.map((cls) => (
                <View
                  key={cls.session_key}
                  style={[
                    styles.sessionCard,
                    { borderLeftColor: getCourseColor(cls.course_color_index) },
                  ]}
                >
                  <View style={styles.sessionInfo}>
                    <Text style={styles.sessionTitle} numberOfLines={1}>
                      {cls.course_name}
                    </Text>
                    <View style={styles.metaRow}>
                      <Text style={styles.metaText}>
                        {formatClock(cls.start_time)}–{formatClock(cls.end_time)}
                      </Text>
                      {cls.room ? (
                        <View style={styles.roomRow}>
                          <MapPin size={11} color={Colors.inkSecondary} />
                          <Text style={styles.metaText}>{cls.room}</Text>
                        </View>
                      ) : null}
                    </View>
                  </View>

                  <View style={styles.attGroup}>
                    <Pressable
                      style={[
                        styles.attBtn,
                        cls.attendance_status === "present" && styles.attPresentActive,
                      ]}
                      onPress={() => void handleAttendance(cls, "present")}
                    >
                      <Check
                        size={15}
                        color={cls.attendance_status === "present" ? Colors.white : Colors.accent}
                      />
                    </Pressable>
                    <Pressable
                      style={[
                        styles.attBtn,
                        styles.attAbsentBase,
                        cls.attendance_status === "absent" && styles.attAbsentActive,
                      ]}
                      onPress={() => void handleAttendance(cls, "absent")}
                    >
                      <X
                        size={15}
                        color={cls.attendance_status === "absent" ? Colors.white : Colors.danger}
                      />
                    </Pressable>
                    <Pressable
                      style={[
                        styles.attBtn,
                        styles.attCancelBase,
                        cls.attendance_status === "cancelled" && styles.attCancelActive,
                      ]}
                      onPress={() => void handleAttendance(cls, "cancelled")}
                    >
                      <MinusCircle
                        size={15}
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

            {/* Per-Subject 75% Tracker */}
            <Text style={[styles.sectionHeading, { marginTop: 18 }]}>75% Subject Tracker</Text>
            {(attendanceSummary?.items ?? []).length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>No subjects tracked in the current semester.</Text>
              </View>
            ) : (
              (attendanceSummary?.items ?? []).map((item) => {
                const m = item.by_sessions;
                const barColor =
                  m.status === "danger"
                    ? Colors.danger
                    : m.status === "borderline"
                      ? Colors.warn
                      : Colors.accent;
                const pct = m.percentage ?? 0;
                return (
                  <View key={item.course_id} style={styles.subjectCard}>
                    <View style={styles.subjectTop}>
                      <Text style={styles.subjectName} numberOfLines={1}>
                        {item.course_name}
                      </Text>
                      <Text style={[styles.subjectPct, { color: barColor }]}>
                        {m.percentage !== null ? `${m.percentage.toFixed(1)}%` : "—"}
                      </Text>
                    </View>
                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          { width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: barColor },
                        ]}
                      />
                    </View>
                    <Text style={styles.subjectMeta}>
                      {m.attended}/{m.held} attended · {m.message}
                    </Text>
                  </View>
                );
              })
            )}
          </>
        ) : subTab === "timetable" ? (
          <>
            <View style={styles.dayTabs}>
              {WEEKDAYS.map((day, idx) => (
                <Pressable
                  key={day}
                  style={[styles.dayTab, selectedDay === idx && styles.dayTabActive]}
                  onPress={() => setSelectedDay(idx)}
                >
                  <Text style={[styles.dayTabText, selectedDay === idx && styles.dayTabTextActive]}>
                    {day}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.rowBetween}>
              <Text style={styles.sectionHeading}>{WEEKDAYS[selectedDay]} (9 AM – 6 PM)</Text>
              <Pressable style={styles.smallAddBtn} onPress={() => setShowSlotModal(true)}>
                <Plus size={14} color={Colors.white} />
                <Text style={styles.smallAddText}>Add Slot</Text>
              </Pressable>
            </View>

            <View style={styles.lunchChip}>
              <Text style={styles.lunchText}>Lunch break reserved: 1:00 PM – 2:00 PM</Text>
            </View>

            {slotsForSelectedDay.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>No classes on {WEEKDAYS[selectedDay]}.</Text>
              </View>
            ) : (
              slotsForSelectedDay.map((slot) => (
                <View
                  key={slot.id}
                  style={[
                    styles.sessionCard,
                    { borderLeftColor: getCourseColor(slot.course_color_index) },
                  ]}
                >
                  <View style={styles.sessionInfo}>
                    <Text style={styles.sessionTitle}>{slot.course_name}</Text>
                    <Text style={styles.metaText}>
                      {formatClock(slot.start_time)}–{formatClock(slot.end_time)} ({slot.duration_hours}
                      h · {slot.class_type}){slot.room ? ` · ${slot.room}` : ""}
                    </Text>
                  </View>
                  <Pressable
                    style={styles.trashBtn}
                    onPress={() =>
                      Alert.alert("Remove slot?", `Delete ${slot.course_name} on ${slot.day_name}?`, [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Delete",
                          style: "destructive",
                          onPress: () => void removeTimetableSlot(slot.id),
                        },
                      ])
                    }
                  >
                    <Trash2 size={16} color={Colors.danger} />
                  </Pressable>
                </View>
              ))
            )}
          </>
        ) : (
          <>
            {/* Holiday OCR + Manual */}
            <View style={styles.ocrCard}>
              <Text style={styles.ocrTitle}>Scan Academic Holiday Calendar (Gemini OCR)</Text>
              <Text style={styles.ocrSub}>
                Snap a photo or pick a screenshot of your college holiday list to auto-skip classes.
              </Text>
              <View style={styles.ocrActions}>
                <Pressable
                  style={styles.ocrBtn}
                  onPress={() => void handleScanHolidayImage(true)}
                  disabled={ocrLoading}
                >
                  <Camera size={15} color={Colors.white} />
                  <Text style={styles.ocrBtnText}>Camera</Text>
                </Pressable>
                <Pressable
                  style={styles.ocrBtnSecondary}
                  onPress={() => void handleScanHolidayImage(false)}
                  disabled={ocrLoading}
                >
                  <ImageIcon size={15} color={Colors.accent} />
                  <Text style={styles.ocrBtnSecondaryText}>Gallery</Text>
                </Pressable>
                <Pressable
                  style={styles.ocrBtnSecondary}
                  onPress={() => setShowHolidayModal(true)}
                >
                  <Plus size={15} color={Colors.accent} />
                  <Text style={styles.ocrBtnSecondaryText}>Manual</Text>
                </Pressable>
              </View>
              {ocrLoading ? (
                <View style={styles.ocrLoadingRow}>
                  <ActivityIndicator size="small" color={Colors.accent} />
                  <Text style={styles.metaText}>Extracting holidays with Gemini Vision…</Text>
                </View>
              ) : null}
            </View>

            <Text style={[styles.sectionHeading, { marginTop: 14 }]}>
              Saved Holidays ({holidays.length})
            </Text>
            {holidays.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>No academic holidays saved yet.</Text>
              </View>
            ) : (
              holidays.map((h) => (
                <View key={h.id} style={styles.holidayItem}>
                  <View style={styles.sessionInfo}>
                    <Text style={styles.sessionTitle}>{h.name}</Text>
                    <Text style={styles.metaText}>
                      {h.date} · {h.source === "image" ? "Extracted via OCR" : "Manual"}
                    </Text>
                  </View>
                  <Pressable onPress={() => void removeHoliday(h.id)} style={styles.trashBtn}>
                    <Trash2 size={16} color={Colors.inkMuted} />
                  </Pressable>
                </View>
              ))
            )}
          </>
        )}
      </ScrollView>

      {/* Add Timetable Slot Modal */}
      <Modal visible={showSlotModal} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>Add {WEEKDAYS[selectedDay]} Class</Text>
              <Pressable onPress={() => setShowSlotModal(false)}>
                <X size={20} color={Colors.inkSecondary} />
              </Pressable>
            </View>

            <Text style={styles.fieldLabel}>Subject</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {academicCourses.map((c) => {
                const active = (slotCourseId ?? academicCourses[0]?.id) === c.id;
                return (
                  <Pressable
                    key={c.id}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => setSlotCourseId(c.id)}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {abbreviateCourse(c.name, 16)}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <Text style={styles.fieldLabel}>Start Time (1–2 PM Lunch)</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {VALID_START_TIMES.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, slotStart === t && styles.chipActive]}
                  onPress={() => setSlotStart(t)}
                >
                  <Text style={[styles.chipText, slotStart === t && styles.chipTextActive]}>
                    {formatClock(t)}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <View style={styles.rowBetween}>
              <View style={styles.chipGroup}>
                {([1, 2] as const).map((d) => (
                  <Pressable
                    key={d}
                    style={[styles.chip, slotDuration === d && styles.chipActive]}
                    onPress={() => setSlotDuration(d)}
                  >
                    <Text style={[styles.chipText, slotDuration === d && styles.chipTextActive]}>
                      {d}h
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.chipGroup}>
                {(["lecture", "lab", "tutorial"] as ClassType[]).map((ct) => (
                  <Pressable
                    key={ct}
                    style={[styles.chip, slotType === ct && styles.chipActive]}
                    onPress={() => setSlotType(ct)}
                  >
                    <Text style={[styles.chipText, slotType === ct && styles.chipTextActive]}>
                      {ct}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <TextInput
              style={styles.input}
              placeholder="Room (optional, e.g., LH-204)"
              placeholderTextColor={Colors.inkMuted}
              value={slotRoom}
              onChangeText={setSlotRoom}
            />

            <Pressable
              style={[styles.saveBtn, savingSlot && { opacity: 0.6 }]}
              onPress={() => void handleAddSlot()}
              disabled={savingSlot}
            >
              <Text style={styles.saveBtnText}>{savingSlot ? "Saving…" : "Save Slot"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Manual Holiday Modal */}
      <Modal visible={showHolidayModal} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>Add Holiday</Text>
              <Pressable onPress={() => setShowHolidayModal(false)}>
                <X size={20} color={Colors.inkSecondary} />
              </Pressable>
            </View>
            <TextInput
              style={styles.input}
              placeholder="Holiday name (e.g., Diwali Break)"
              placeholderTextColor={Colors.inkMuted}
              value={holName}
              onChangeText={setHolName}
            />
            <TextInput
              style={styles.input}
              placeholder="Start date (YYYY-MM-DD)"
              placeholderTextColor={Colors.inkMuted}
              value={holStart}
              onChangeText={setHolStart}
            />
            <TextInput
              style={styles.input}
              placeholder="End date (optional, YYYY-MM-DD)"
              placeholderTextColor={Colors.inkMuted}
              value={holEnd}
              onChangeText={setHolEnd}
            />
            <Pressable
              style={[styles.saveBtn, savingHol && { opacity: 0.6 }]}
              onPress={() => void handleAddHoliday()}
              disabled={savingHol}
            >
              <Text style={styles.saveBtnText}>{savingHol ? "Saving…" : "Save Holiday"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bgCanvas },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, gap: 10 },
  title: { fontSize: 24, fontWeight: "800", color: Colors.inkPrimary },
  segment: {
    flexDirection: "row",
    backgroundColor: Colors.bgRail,
    borderRadius: Radius.md,
    padding: 3,
  },
  segBtn: { flex: 1, paddingVertical: 8, alignItems: "center", borderRadius: Radius.sm },
  segBtnActive: { backgroundColor: Colors.bgSheet },
  segText: { fontSize: 12, fontWeight: "700", color: Colors.inkSecondary },
  segTextActive: { color: Colors.accent },
  scroll: { paddingHorizontal: 16, paddingBottom: 32, paddingTop: 6 },
  overallCard: {
    backgroundColor: Colors.accent,
    borderRadius: Radius.lg,
    padding: 16,
    marginBottom: 16,
  },
  overallLabel: { fontSize: 10, fontWeight: "800", letterSpacing: 1, color: "#CFE8DF" },
  overallPct: { fontSize: 32, fontWeight: "800", color: Colors.white, marginVertical: 2 },
  overallMeta: { fontSize: 12, color: "#E6F2EE" },
  sectionHeading: {
    fontSize: 15,
    fontWeight: "800",
    color: Colors.inkPrimary,
    marginBottom: 8,
  },
  holidayBox: {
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
  holidayBoxText: { fontSize: 12, fontWeight: "700", color: Colors.warn, flex: 1 },
  emptyCard: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 16,
    alignItems: "center",
  },
  emptyText: { fontSize: 13, color: Colors.inkMuted },
  sessionCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    borderLeftWidth: 4,
    padding: 12,
    marginBottom: 8,
    gap: 8,
  },
  sessionInfo: { flex: 1 },
  sessionTitle: { fontSize: 14, fontWeight: "700", color: Colors.inkPrimary },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
  roomRow: { flexDirection: "row", alignItems: "center", gap: 3 },
  metaText: { fontSize: 12, color: Colors.inkSecondary },
  attGroup: { flexDirection: "row", gap: 6 },
  attBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: Colors.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  attPresentActive: { backgroundColor: Colors.accent },
  attAbsentBase: { backgroundColor: Colors.dangerTint },
  attAbsentActive: { backgroundColor: Colors.danger },
  attCancelBase: { backgroundColor: Colors.bgRail },
  attCancelActive: { backgroundColor: Colors.inkSecondary },
  subjectCard: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 12,
    marginBottom: 8,
    gap: 6,
  },
  subjectTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  subjectName: { fontSize: 14, fontWeight: "700", color: Colors.inkPrimary, flex: 1, marginRight: 8 },
  subjectPct: { fontSize: 15, fontWeight: "800" },
  progressTrack: { height: 7, backgroundColor: Colors.bgRail, borderRadius: 4, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 4 },
  subjectMeta: { fontSize: 12, color: Colors.inkSecondary },
  dayTabs: { flexDirection: "row", gap: 6, marginBottom: 14 },
  dayTab: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: Radius.md,
    backgroundColor: Colors.bgSheet,
    borderWidth: 1,
    borderColor: Colors.hairline,
    alignItems: "center",
  },
  dayTabActive: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  dayTabText: { fontSize: 12, fontWeight: "700", color: Colors.inkSecondary },
  dayTabTextActive: { color: Colors.white },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  smallAddBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: Colors.accent,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
  },
  smallAddText: { fontSize: 12, fontWeight: "700", color: Colors.white },
  lunchChip: {
    backgroundColor: Colors.bgRail,
    borderRadius: Radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 10,
  },
  lunchText: { fontSize: 11, fontWeight: "600", color: Colors.inkSecondary },
  trashBtn: { padding: 6 },
  ocrCard: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 14,
    gap: 8,
  },
  ocrTitle: { fontSize: 15, fontWeight: "800", color: Colors.inkPrimary },
  ocrSub: { fontSize: 12, lineHeight: 17, color: Colors.inkSecondary },
  ocrActions: { flexDirection: "row", gap: 8, marginTop: 4 },
  ocrBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: Colors.accent,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  ocrBtnText: { fontSize: 13, fontWeight: "700", color: Colors.white },
  ocrBtnSecondary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: Colors.accentTint,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  ocrBtnSecondaryText: { fontSize: 13, fontWeight: "700", color: Colors.accent },
  ocrLoadingRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  holidayItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 12,
    marginBottom: 8,
  },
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
    gap: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: "800", color: Colors.inkPrimary },
  fieldLabel: { fontSize: 12, fontWeight: "700", color: Colors.inkSecondary },
  chipGroup: { flexDirection: "row", gap: 6 },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Colors.hairline,
    marginRight: 6,
  },
  chipActive: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  chipText: { fontSize: 12, fontWeight: "600", color: Colors.inkPrimary },
  chipTextActive: { color: Colors.white },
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
  saveBtn: {
    backgroundColor: Colors.accent,
    borderRadius: Radius.md,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 4,
  },
  saveBtnText: { fontSize: 15, fontWeight: "700", color: Colors.white },
});
