import { FlashList } from "@shopify/flash-list";
import { CheckCheck, ExternalLink, FileText, Megaphone } from "lucide-react-native";
import React, { useCallback, useState } from "react";
import { Linking, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Announcement, AppNotification, CourseMaterial } from "../../src/api/types";
import { OfflineStatusBar } from "../../src/components/OfflineStatusBar";
import { useClassHelper } from "../../src/context/ClassHelperContext";
import { Colors, getCourseColor, Radius } from "../../src/theme/tokens";
import { formatRelativeTime } from "../../src/utils/time";

type UpdatesTab = "notifications" | "announcements" | "materials";

export default function UpdatesScreen() {
  const {
    notifications,
    unreadCount,
    announcements,
    materials,
    syncing,
    refreshAll,
    markNotificationRead,
    markAllNotificationsRead,
  } = useClassHelper();

  const [tab, setTab] = useState<UpdatesTab>("notifications");

  const renderNotification = useCallback(
    ({ item }: { item: AppNotification }) => (
      <Pressable
        style={[styles.card, !item.is_read && styles.unreadCard]}
        onPress={() => {
          if (!item.is_read) void markNotificationRead(item.id);
          if (item.target_url && item.target_url.startsWith("http")) {
            void Linking.openURL(item.target_url);
          }
        }}
      >
        <View style={styles.rowTop}>
          <Text style={styles.kindTag}>{item.kind.replace(/_/g, " ")}</Text>
          <Text style={styles.timeText}>{formatRelativeTime(item.created_at)}</Text>
        </View>
        <Text style={styles.cardTitle}>{item.title}</Text>
        <Text style={styles.cardBody}>{item.body}</Text>
      </Pressable>
    ),
    [markNotificationRead]
  );

  const renderAnnouncement = useCallback(
    ({ item }: { item: Announcement }) => (
      <View
        style={[
          styles.card,
          { borderLeftWidth: 4, borderLeftColor: getCourseColor(item.course_color_index) },
        ]}
      >
        <View style={styles.rowTop}>
          <View style={styles.courseRow}>
            <Megaphone size={13} color={Colors.accent} />
            <Text style={styles.courseName} numberOfLines={1}>
              {item.course_name}
            </Text>
          </View>
          <Text style={styles.timeText}>{formatRelativeTime(item.posted_at)}</Text>
        </View>
        <Text style={styles.cardBody}>{item.text}</Text>
        {item.attachments.length > 0 ? (
          <View style={styles.attachWrap}>
            {item.attachments.map((att, idx) => (
              <Pressable
                key={`${att.url}-${idx}`}
                style={styles.attachChip}
                onPress={() => void Linking.openURL(att.url)}
              >
                <ExternalLink size={12} color={Colors.accent} />
                <Text style={styles.attachText} numberOfLines={1}>
                  {att.title}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    ),
    []
  );

  const renderMaterial = useCallback(
    ({ item }: { item: CourseMaterial }) => (
      <View
        style={[
          styles.card,
          { borderLeftWidth: 4, borderLeftColor: getCourseColor(item.course_color_index) },
        ]}
      >
        <View style={styles.rowTop}>
          <View style={styles.courseRow}>
            <FileText size={13} color={Colors.accent} />
            <Text style={styles.courseName} numberOfLines={1}>
              {item.course_name}
            </Text>
          </View>
          <Text style={styles.timeText}>{formatRelativeTime(item.posted_at)}</Text>
        </View>
        <Text style={styles.cardTitle}>{item.title}</Text>
        {item.description ? <Text style={styles.cardBody}>{item.description}</Text> : null}
        {item.attachments.length > 0 ? (
          <View style={styles.attachWrap}>
            {item.attachments.map((att, idx) => (
              <Pressable
                key={`${att.url}-${idx}`}
                style={styles.attachChip}
                onPress={() => void Linking.openURL(att.url)}
              >
                <ExternalLink size={12} color={Colors.accent} />
                <Text style={styles.attachText} numberOfLines={1}>
                  {att.title}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    ),
    []
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <Text style={styles.title}>Updates</Text>
          {tab === "notifications" && unreadCount > 0 ? (
            <Pressable
              style={styles.markAllBtn}
              onPress={() => void markAllNotificationsRead()}
            >
              <CheckCheck size={14} color={Colors.accent} />
              <Text style={styles.markAllText}>Mark all read</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.segment}>
          {(["notifications", "announcements", "materials"] as UpdatesTab[]).map((t) => (
            <Pressable
              key={t}
              style={[styles.segBtn, tab === t && styles.segBtnActive]}
              onPress={() => setTab(t)}
            >
              <Text style={[styles.segText, tab === t && styles.segTextActive]}>
                {t === "notifications"
                  ? `Alerts${unreadCount > 0 ? ` (${unreadCount})` : ""}`
                  : t === "announcements"
                    ? "Stream"
                    : "Materials"}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <OfflineStatusBar />

      <View style={styles.listWrap}>
        {tab === "notifications" ? (
          <FlashList
            data={notifications}
            renderItem={renderNotification}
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
                <Text style={styles.emptyText}>No alerts yet.</Text>
              </View>
            }
          />
        ) : tab === "announcements" ? (
          <FlashList
            data={announcements}
            renderItem={renderAnnouncement}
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
                <Text style={styles.emptyText}>No announcements yet.</Text>
              </View>
            }
          />
        ) : (
          <FlashList
            data={materials}
            renderItem={renderMaterial}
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
                <Text style={styles.emptyText}>No course materials yet.</Text>
              </View>
            }
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bgCanvas },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, gap: 10 },
  headerTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title: { fontSize: 24, fontWeight: "800", color: Colors.inkPrimary },
  markAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: Colors.accentTint,
  },
  markAllText: { fontSize: 12, fontWeight: "700", color: Colors.accent },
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
  listWrap: { flex: 1 },
  listContent: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 28 },
  card: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 12,
    marginBottom: 10,
    gap: 5,
  },
  unreadCard: {
    borderColor: Colors.accent,
    backgroundColor: "#F2FAF7",
  },
  rowTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  kindTag: {
    fontSize: 10,
    fontWeight: "800",
    textTransform: "uppercase",
    color: Colors.accent,
  },
  courseRow: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1 },
  courseName: { fontSize: 12, fontWeight: "700", color: Colors.accent, flex: 1 },
  timeText: { fontSize: 11, color: Colors.inkMuted },
  cardTitle: { fontSize: 14, fontWeight: "700", color: Colors.inkPrimary },
  cardBody: { fontSize: 13, lineHeight: 19, color: Colors.inkSecondary },
  attachWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  attachChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: Colors.accentTint,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: Radius.sm,
    maxWidth: "100%",
  },
  attachText: { fontSize: 12, fontWeight: "600", color: Colors.accent, flexShrink: 1 },
  emptyBox: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 24,
    alignItems: "center",
  },
  emptyText: { fontSize: 13, color: Colors.inkMuted },
});
