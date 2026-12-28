import { Image } from "expo-image";
import {
  Bell,
  LayoutGrid,
  LogOut,
  RefreshCw,
  Send,
  Sparkles,
} from "lucide-react-native";
import React, { useEffect, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api } from "../../src/api/client";
import { OfflineStatusBar } from "../../src/components/OfflineStatusBar";
import { useClassHelper } from "../../src/context/ClassHelperContext";
import {
  getSavedMobilePushToken,
  registerForMobilePushNotifications,
} from "../../src/notifications/pushManager";
import { Colors, Radius } from "../../src/theme/tokens";
import { formatRelativeTime } from "../../src/utils/time";
import { refreshAllAndroidWidgets } from "../../src/widgets/refreshWidgets";

export default function SettingsScreen() {
  const {
    user,
    preferences,
    widgetSummary,
    syncing,
    triggerRemoteSync,
    updatePreferences,
    logout,
  } = useClassHelper();

  const [pushToken, setPushToken] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    void getSavedMobilePushToken().then(setPushToken);
  }, []);

  const handleSync = async () => {
    setBusyAction("sync");
    try {
      const msg = await triggerRemoteSync();
      Alert.alert("Sync complete", msg);
    } catch (err) {
      Alert.alert("Sync failed", err instanceof Error ? err.message : "Could not reach server.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleEnablePush = async () => {
    setBusyAction("push");
    try {
      const res = await registerForMobilePushNotifications();
      if (res.ok && res.token) {
        setPushToken(res.token);
        Alert.alert("Native Push Enabled", "This Android device is registered for FCM alerts.");
      } else {
        Alert.alert("Push Setup Info", res.reason || "Could not enable native push.");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestPush = async () => {
    setBusyAction("test");
    try {
      const res = await api.sendTestPush();
      Alert.alert(
        "Test Push Sent",
        `Delivered: ${res.delivered}, Failed: ${res.failed}${
          res.detail ? `\n${res.detail}` : ""
        }`
      );
    } catch (err) {
      Alert.alert("Test Failed", err instanceof Error ? err.message : "Could not send test push.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDailyNow = async (kind: "morning_brief" | "attendance_nudge") => {
    setBusyAction(kind);
    try {
      const res = await api.sendDailyPushNow(kind);
      Alert.alert(
        res.sent ? "Sent!" : "Skipped",
        res.sent
          ? `${res.title}\n${res.body}`
          : res.skipped_reason || "No items needed a nudge today."
      );
    } catch (err) {
      Alert.alert("Failed", err instanceof Error ? err.message : "Could not trigger brief.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshWidgets = async () => {
    setBusyAction("widgets");
    try {
      await refreshAllAndroidWidgets(widgetSummary);
      Alert.alert("Widgets Refreshed", "All 4 Android home-screen widgets were updated.");
    } finally {
      setBusyAction(null);
    }
  };

  const semesters = preferences?.semesters ?? [
    "Sem 1",
    "Sem 2",
    "Sem 3",
    "Sem 4",
    "Sem 5",
    "Sem 6",
    "Sem 7",
    "Sem 8",
  ];

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>Settings</Text>
      </View>

      <OfflineStatusBar />

      <ScrollView contentContainerStyle={styles.scroll}>
        {/* Profile Card */}
        <View style={styles.card}>
          <View style={styles.profileRow}>
            {user?.picture_url ? (
              <Image source={{ uri: user.picture_url }} style={styles.avatar} contentFit="cover" />
            ) : (
              <View style={styles.avatarFallback}>
                <Text style={styles.avatarInitial}>
                  {(user?.name || "S").slice(0, 1).toUpperCase()}
                </Text>
              </View>
            )}
            <View style={styles.profileInfo}>
              <Text style={styles.profileName}>{user?.name || "Student"}</Text>
              <Text style={styles.profileEmail}>{user?.email || ""}</Text>
              <Text style={styles.profileMeta}>
                Last synced: {formatRelativeTime(user?.last_synced_at ?? null)}
              </Text>
            </View>
          </View>

          <Pressable
            style={[styles.primaryBtn, (syncing || busyAction === "sync") && { opacity: 0.6 }]}
            onPress={() => void handleSync()}
            disabled={syncing || busyAction === "sync"}
          >
            <RefreshCw size={15} color={Colors.white} />
            <Text style={styles.primaryBtnText}>
              {busyAction === "sync" ? "Syncing Classroom & Gmail…" : "Sync Classroom & Gmail Now"}
            </Text>
          </Pressable>
        </View>

        {/* Active Semester */}
        <View style={styles.card}>
          <Text style={styles.cardHeading}>Active Semester</Text>
          <Text style={styles.cardSub}>
            Scoping hides older semester timetables, deadlines, and attendance counts.
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.semRow}>
            {semesters.map((sem) => {
              const active = preferences?.current_semester === sem;
              return (
                <Pressable
                  key={sem}
                  style={[styles.semChip, active && styles.semChipActive]}
                  onPress={() => void updatePreferences({ current_semester: sem })}
                >
                  <Text style={[styles.semText, active && styles.semTextActive]}>{sem}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {/* Native Push Notifications (FCM) */}
        <View style={styles.card}>
          <View style={styles.headingRow}>
            <Bell size={16} color={Colors.accent} />
            <Text style={styles.cardHeading}>Native Android Push (FCM)</Text>
          </View>
          <Text style={styles.cardSub}>
            {pushToken
              ? "Device registered for native FCM alerts."
              : "Tap below to register this phone for native push notifications."}
          </Text>

          <View style={styles.actionRow}>
            <Pressable
              style={styles.secondaryBtn}
              onPress={() => void handleEnablePush()}
              disabled={busyAction !== null}
            >
              <Text style={styles.secondaryBtnText}>
                {pushToken ? "Re-register Device" : "Enable Native Push"}
              </Text>
            </Pressable>
            <Pressable
              style={styles.secondaryBtn}
              onPress={() => void handleTestPush()}
              disabled={busyAction !== null}
            >
              <Send size={13} color={Colors.accent} />
              <Text style={styles.secondaryBtnText}>Test Push</Text>
            </Pressable>
          </View>

          <View style={styles.toggleRow}>
            <View style={styles.toggleCopy}>
              <Text style={styles.toggleTitle}>
                Morning Brief ({preferences?.morning_brief_time || "08:15"})
              </Text>
              <Text style={styles.toggleSub}>Skipped automatically on weekends & holidays</Text>
            </View>
            <Switch
              value={Boolean(preferences?.morning_brief_enabled ?? true)}
              onValueChange={(v) => void updatePreferences({ morning_brief_enabled: v })}
              trackColor={{ false: Colors.hairline, true: Colors.accent }}
            />
          </View>

          <View style={styles.toggleRow}>
            <View style={styles.toggleCopy}>
              <Text style={styles.toggleTitle}>
                Evening Attendance Nudge ({preferences?.attendance_nudge_time || "18:30"})
              </Text>
              <Text style={styles.toggleSub}>Fires only if classes remain unmarked today</Text>
            </View>
            <Switch
              value={Boolean(preferences?.attendance_nudge_enabled ?? true)}
              onValueChange={(v) => void updatePreferences({ attendance_nudge_enabled: v })}
              trackColor={{ false: Colors.hairline, true: Colors.accent }}
            />
          </View>

          <View style={styles.actionRow}>
            <Pressable
              style={styles.ghostBtn}
              onPress={() => void handleDailyNow("morning_brief")}
              disabled={busyAction !== null}
            >
              <Sparkles size={13} color={Colors.inkSecondary} />
              <Text style={styles.ghostBtnText}>Send Morning Brief</Text>
            </Pressable>
            <Pressable
              style={styles.ghostBtn}
              onPress={() => void handleDailyNow("attendance_nudge")}
              disabled={busyAction !== null}
            >
              <Sparkles size={13} color={Colors.inkSecondary} />
              <Text style={styles.ghostBtnText}>Send Nudge Now</Text>
            </Pressable>
          </View>
        </View>

        {/* Android Home-Screen Widgets */}
        <View style={styles.card}>
          <View style={styles.headingRow}>
            <LayoutGrid size={16} color={Colors.accent} />
            <Text style={styles.cardHeading}>Android Home-Screen Widgets (4)</Text>
          </View>
          <Text style={styles.cardSub}>
            Long-press your Android home screen → Widgets → ClassHelper to add:
          </Text>
          <View style={styles.widgetList}>
            <Text style={styles.widgetBullet}>• Full Week Calendar (Mon–Sun classes, exams & holidays)</Text>
            <Text style={styles.widgetBullet}>• Today’s Classes (with 1-tap Present / Absent)</Text>
            <Text style={styles.widgetBullet}>• Next Deadlines (overdue & upcoming countdowns)</Text>
            <Text style={styles.widgetBullet}>• 75% Attendance Watch (risk & safe-to-miss math)</Text>
          </View>
          <Pressable
            style={styles.secondaryBtn}
            onPress={() => void handleRefreshWidgets()}
            disabled={busyAction === "widgets"}
          >
            <RefreshCw size={14} color={Colors.accent} />
            <Text style={styles.secondaryBtnText}>Refresh All Widgets Now</Text>
          </Pressable>
        </View>

        {/* Sign Out */}
        <Pressable
          style={styles.logoutBtn}
          onPress={() =>
            Alert.alert("Sign out?", "Cached offline data on this phone will be cleared.", [
              { text: "Cancel", style: "cancel" },
              { text: "Sign Out", style: "destructive", onPress: () => void logout() },
            ])
          }
        >
          <LogOut size={16} color={Colors.danger} />
          <Text style={styles.logoutText}>Sign Out</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bgCanvas },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  title: { fontSize: 24, fontWeight: "800", color: Colors.inkPrimary },
  scroll: { paddingHorizontal: 16, paddingBottom: 36, gap: 14 },
  card: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 14,
    gap: 10,
  },
  profileRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar: { width: 48, height: 48, borderRadius: 24 },
  avatarFallback: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: { fontSize: 20, fontWeight: "800", color: Colors.accent },
  profileInfo: { flex: 1 },
  profileName: { fontSize: 16, fontWeight: "800", color: Colors.inkPrimary },
  profileEmail: { fontSize: 12, color: Colors.inkSecondary },
  profileMeta: { fontSize: 11, color: Colors.inkMuted, marginTop: 2 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: Colors.accent,
    paddingVertical: 12,
    borderRadius: Radius.md,
  },
  primaryBtnText: { fontSize: 14, fontWeight: "700", color: Colors.white },
  headingRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  cardHeading: { fontSize: 15, fontWeight: "800", color: Colors.inkPrimary },
  cardSub: { fontSize: 12, lineHeight: 17, color: Colors.inkSecondary },
  semRow: { flexGrow: 0 },
  semChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Colors.hairline,
    marginRight: 8,
  },
  semChipActive: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  semText: { fontSize: 12, fontWeight: "700", color: Colors.inkSecondary },
  semTextActive: { color: Colors.white },
  actionRow: { flexDirection: "row", gap: 8 },
  secondaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: Colors.accentTint,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  secondaryBtnText: { fontSize: 12, fontWeight: "700", color: Colors.accent },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 4,
  },
  toggleCopy: { flex: 1 },
  toggleTitle: { fontSize: 13, fontWeight: "700", color: Colors.inkPrimary },
  toggleSub: { fontSize: 11, color: Colors.inkSecondary },
  ghostBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    borderColor: Colors.hairline,
    paddingVertical: 9,
    borderRadius: Radius.md,
  },
  ghostBtnText: { fontSize: 11, fontWeight: "700", color: Colors.inkSecondary },
  widgetList: { gap: 4, paddingLeft: 2 },
  widgetBullet: { fontSize: 12, color: Colors.inkPrimary, lineHeight: 18 },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: Colors.dangerTint,
    borderWidth: 1,
    borderColor: "#FCA5A5",
    paddingVertical: 13,
    borderRadius: Radius.md,
  },
  logoutText: { fontSize: 14, fontWeight: "700", color: Colors.danger },
});
