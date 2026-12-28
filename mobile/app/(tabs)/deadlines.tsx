import { FlashList } from "@shopify/flash-list";
import {
  Check,
  ExternalLink,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Linking,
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
import type { Assignment, ManualWorkType } from "../../src/api/types";
import { OfflineStatusBar } from "../../src/components/OfflineStatusBar";
import { useClassHelper } from "../../src/context/ClassHelperContext";
import { Colors, getCourseColor, Radius } from "../../src/theme/tokens";
import {
  abbreviateCourse,
  formatCountdown,
  formatLocalDeadline,
  toLocalIso,
} from "../../src/utils/time";

type FilterTab = "active" | "missing" | "upcoming" | "done" | "all";

const FILTERS: Array<{ id: FilterTab; label: string }> = [
  { id: "active", label: "Active" },
  { id: "missing", label: "Overdue" },
  { id: "upcoming", label: "Upcoming" },
  { id: "done", label: "Done" },
  { id: "all", label: "All" },
];

const WORK_TYPES: ManualWorkType[] = [
  "EXAM",
  "QUIZ",
  "LAB",
  "VIVA",
  "ASSIGNMENT",
  "PERSONAL",
];

const AssignmentCard = React.memo(function AssignmentCard({
  item,
  nowMs,
  onToggleDone,
  onDelete,
}: {
  item: Assignment;
  nowMs: number;
  onToggleDone: (id: number, done: boolean) => void;
  onDelete: (id: number, title: string) => void;
}) {
  const isDone = item.derived_status === "turned_in" || item.derived_status === "graded";
  const isMissing = item.derived_status === "missing";
  const isSoon = item.derived_status === "due_soon";
  const badgeBg = isDone
    ? Colors.bgRail
    : isMissing
      ? Colors.dangerTint
      : isSoon
        ? Colors.warnTint
        : Colors.accentTint;
  const badgeText = isDone
    ? Colors.inkSecondary
    : isMissing
      ? Colors.danger
      : isSoon
        ? Colors.warn
        : Colors.accent;

  return (
    <View
      style={[
        styles.card,
        { borderLeftColor: getCourseColor(item.course_color_index) },
      ]}
    >
      <View style={styles.cardTop}>
        <Pressable
          style={[styles.checkBtn, isDone && styles.checkBtnDone]}
          onPress={() => onToggleDone(item.id, !isDone)}
        >
          {isDone ? <Check size={14} color={Colors.white} /> : null}
        </Pressable>

        <View style={styles.cardMain}>
          <Text style={[styles.cardTitle, isDone && styles.cardTitleDone]} numberOfLines={2}>
            {item.title}
          </Text>
          <Text style={styles.cardCourse} numberOfLines={1}>
            {item.course_name} · {item.work_type}
          </Text>
        </View>

        {item.source === "manual" ? (
          <Pressable
            style={styles.deleteBtn}
            onPress={() => onDelete(item.id, item.title)}
          >
            <Trash2 size={15} color={Colors.inkMuted} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.cardFooter}>
        <Text style={styles.dueText}>
          {formatLocalDeadline(item.due_at, item.has_due_time)}
        </Text>
        <View style={styles.footerRight}>
          <View style={[styles.countdownBadge, { backgroundColor: badgeBg }]}>
            <Text style={[styles.countdownText, { color: badgeText }]}>
              {isDone
                ? item.assigned_grade !== null
                  ? `Graded (${item.assigned_grade})`
                  : "Turned in"
                : formatCountdown(item.due_at, nowMs)}
            </Text>
          </View>
          {item.alternate_link ? (
            <Pressable
              style={styles.linkBtn}
              onPress={() => void Linking.openURL(item.alternate_link!)}
            >
              <ExternalLink size={14} color={Colors.accent} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

export default function DeadlinesScreen() {
  const {
    assignments,
    courses,
    syncing,
    refreshAll,
    toggleAssignmentDone,
    createManualTask,
    deleteManualTask,
  } = useClassHelper();

  const [filter, setFilter] = useState<FilterTab>("active");
  const [search, setSearch] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState("");
  const [workType, setWorkType] = useState<ManualWorkType>("EXAM");
  const [dueDate, setDueDate] = useState(() => toLocalIso());
  const [dueTime, setDueTime] = useState("23:59");
  const [courseId, setCourseId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assignments.filter((a) => {
      const isDone = a.derived_status === "turned_in" || a.derived_status === "graded";
      if (filter === "active" && isDone) return false;
      if (filter === "missing" && a.derived_status !== "missing") return false;
      if (
        filter === "upcoming" &&
        a.derived_status !== "due_soon" &&
        a.derived_status !== "upcoming"
      ) {
        return false;
      }
      if (filter === "done" && !isDone) return false;
      if (q) {
        const hay = `${a.title} ${a.course_name} ${a.work_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assignments, filter, search]);

  const handleToggleDone = useCallback(
    (id: number, done: boolean) => {
      void toggleAssignmentDone(id, done).catch((err) => {
        Alert.alert("Update failed", err instanceof Error ? err.message : "Offline or error.");
      });
    },
    [toggleAssignmentDone]
  );

  const handleDelete = useCallback(
    (id: number, itemTitle: string) => {
      Alert.alert("Delete task?", `Remove "${itemTitle}" from ClassHelper?`, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => void deleteManualTask(id),
        },
      ]);
    },
    [deleteManualTask]
  );

  const handleCreate = async () => {
    if (!title.trim()) return;
    setSaving(true);
    try {
      const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDate.trim())
        ? dueDate.trim()
        : toLocalIso();
      const isoTime = /^\d{2}:\d{2}$/.test(dueTime.trim()) ? dueTime.trim() : "23:59";
      await createManualTask({
        title: title.trim(),
        course_id: courseId,
        work_type: workType,
        due_at: new Date(`${isoDate}T${isoTime}:00`).toISOString(),
        has_due_time: true,
      });
      setTitle("");
      setShowAdd(false);
    } catch (err) {
      Alert.alert("Could not save", err instanceof Error ? err.message : "Try again.");
    } finally {
      setSaving(false);
    }
  };

  const renderItem = useCallback(
    ({ item }: { item: Assignment }) => (
      <AssignmentCard
        item={item}
        nowMs={nowMs}
        onToggleDone={handleToggleDone}
        onDelete={handleDelete}
      />
    ),
    [nowMs, handleToggleDone, handleDelete]
  );

  const academicCourses = useMemo(
    () => courses.filter((c) => c.source !== "manual"),
    [courses]
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Deadlines</Text>
          <Text style={styles.subtitle}>
            {filtered.length} item{filtered.length === 1 ? "" : "s"}
          </Text>
        </View>
        <Pressable style={styles.addBtn} onPress={() => setShowAdd(true)}>
          <Plus size={15} color={Colors.white} />
          <Text style={styles.addBtnText}>Add</Text>
        </Pressable>
      </View>

      <OfflineStatusBar />

      <View style={styles.controls}>
        <View style={styles.searchBox}>
          <Search size={15} color={Colors.inkMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search assignments, exams, courses…"
            placeholderTextColor={Colors.inkMuted}
            value={search}
            onChangeText={setSearch}
          />
          {search.length > 0 ? (
            <Pressable onPress={() => setSearch("")}>
              <X size={15} color={Colors.inkMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {FILTERS.map((f) => (
            <Pressable
              key={f.id}
              style={[styles.filterPill, filter === f.id && styles.filterPillActive]}
              onPress={() => setFilter(f.id)}
            >
              <Text
                style={[styles.filterText, filter === f.id && styles.filterTextActive]}
              >
                {f.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>

      <View style={styles.listWrap}>
        <FlashList
          data={filtered}
          renderItem={renderItem}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={syncing}
              onRefresh={() => void refreshAll()}
              tintColor={Colors.accent}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>Nothing here right now</Text>
              <Text style={styles.emptySub}>
                Pull to refresh or tap + Add to log an exam, quiz, lab, or viva.
              </Text>
            </View>
          }
        />
      </View>

      <Modal visible={showAdd} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add Task / Exam</Text>
              <Pressable onPress={() => setShowAdd(false)}>
                <X size={20} color={Colors.inkSecondary} />
              </Pressable>
            </View>

            <View style={styles.typeRow}>
              {WORK_TYPES.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.typeChip, workType === t && styles.typeChipActive]}
                  onPress={() => setWorkType(t)}
                >
                  <Text
                    style={[
                      styles.typeChipText,
                      workType === t && styles.typeChipTextActive,
                    ]}
                  >
                    {t}
                  </Text>
                </Pressable>
              ))}
            </View>

            <TextInput
              style={styles.input}
              placeholder="Title (e.g., DBMS Viva)"
              placeholderTextColor={Colors.inkMuted}
              value={title}
              onChangeText={setTitle}
            />
            <View style={styles.twoCol}>
              <TextInput
                style={[styles.input, styles.halfInput]}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={Colors.inkMuted}
                value={dueDate}
                onChangeText={setDueDate}
              />
              <TextInput
                style={[styles.input, styles.halfInput]}
                placeholder="HH:MM"
                placeholderTextColor={Colors.inkMuted}
                value={dueTime}
                onChangeText={setDueTime}
              />
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <Pressable
                style={[styles.courseChip, courseId === null && styles.courseChipActive]}
                onPress={() => setCourseId(null)}
              >
                <Text style={styles.courseChipText}>General</Text>
              </Pressable>
              {academicCourses.map((c) => (
                <Pressable
                  key={c.id}
                  style={[styles.courseChip, courseId === c.id && styles.courseChipActive]}
                  onPress={() => setCourseId(c.id)}
                >
                  <Text style={styles.courseChipText}>{abbreviateCourse(c.name, 16)}</Text>
                </Pressable>
              ))}
            </ScrollView>

            <Pressable
              style={[styles.saveBtn, saving && { opacity: 0.6 }]}
              onPress={() => void handleCreate()}
              disabled={saving}
            >
              <Text style={styles.saveBtnText}>{saving ? "Saving…" : "Save"}</Text>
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
    paddingBottom: 6,
  },
  title: { fontSize: 24, fontWeight: "800", color: Colors.inkPrimary },
  subtitle: { fontSize: 12, color: Colors.inkSecondary },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: Colors.accent,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radius.pill,
  },
  addBtnText: { fontSize: 13, fontWeight: "700", color: Colors.white },
  controls: { paddingHorizontal: 16, paddingTop: 8, gap: 10 },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: Colors.bgSheet,
    borderWidth: 1,
    borderColor: Colors.hairline,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: { flex: 1, fontSize: 14, color: Colors.inkPrimary },
  filterRow: { gap: 6, paddingBottom: 6 },
  filterPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    backgroundColor: Colors.bgRail,
  },
  filterPillActive: { backgroundColor: Colors.accent },
  filterText: { fontSize: 12, fontWeight: "700", color: Colors.inkSecondary },
  filterTextActive: { color: Colors.white },
  listWrap: { flex: 1 },
  listContent: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 30 },
  card: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    borderLeftWidth: 4,
    padding: 12,
    marginBottom: 10,
    gap: 10,
  },
  cardTop: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  checkBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: Colors.accent,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  checkBtnDone: { backgroundColor: Colors.accent },
  cardMain: { flex: 1 },
  cardTitle: { fontSize: 15, fontWeight: "700", color: Colors.inkPrimary },
  cardTitleDone: { textDecorationLine: "line-through", color: Colors.inkMuted },
  cardCourse: { fontSize: 12, color: Colors.inkSecondary, marginTop: 2 },
  deleteBtn: { padding: 4 },
  cardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  dueText: { fontSize: 12, color: Colors.inkSecondary, flex: 1 },
  footerRight: { flexDirection: "row", alignItems: "center", gap: 6 },
  countdownBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  countdownText: { fontSize: 11, fontWeight: "700" },
  linkBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: Colors.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyBox: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 24,
    alignItems: "center",
    marginTop: 12,
  },
  emptyTitle: { fontSize: 15, fontWeight: "700", color: Colors.inkPrimary },
  emptySub: { fontSize: 13, color: Colors.inkSecondary, textAlign: "center", marginTop: 4 },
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
  modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  modalTitle: { fontSize: 17, fontWeight: "800", color: Colors.inkPrimary },
  typeRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  typeChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: Colors.bgRail,
  },
  typeChipActive: { backgroundColor: Colors.accent },
  typeChipText: { fontSize: 11, fontWeight: "700", color: Colors.inkSecondary },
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
  twoCol: { flexDirection: "row", gap: 10 },
  halfInput: { flex: 1 },
  courseChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Colors.hairline,
    marginRight: 6,
  },
  courseChipActive: { backgroundColor: Colors.accentTint, borderColor: Colors.accent },
  courseChipText: { fontSize: 12, fontWeight: "600", color: Colors.inkPrimary },
  saveBtn: {
    backgroundColor: Colors.accent,
    borderRadius: Radius.md,
    paddingVertical: 14,
    alignItems: "center",
  },
  saveBtnText: { fontSize: 15, fontWeight: "700", color: Colors.white },
});
