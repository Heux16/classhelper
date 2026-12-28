import { CloudOff, RefreshCw, WifiOff } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useClassHelper } from "../context/ClassHelperContext";
import { Colors, Radius } from "../theme/tokens";
import { formatRelativeTime } from "../utils/time";

export function OfflineStatusBar() {
  const { isOnline, pendingOfflineCount, lastUpdatedAt, refreshAll, syncing } =
    useClassHelper();

  if (isOnline && pendingOfflineCount === 0) {
    return null;
  }

  return (
    <View style={[styles.bar, !isOnline ? styles.offlineBar : styles.queueBar]}>
      <View style={styles.left}>
        {!isOnline ? (
          <WifiOff size={15} color={Colors.warn} />
        ) : (
          <CloudOff size={15} color={Colors.accent} />
        )}
        <Text style={[styles.text, !isOnline ? styles.offlineText : styles.queueText]}>
          {!isOnline
            ? `Offline mode · Cached ${formatRelativeTime(lastUpdatedAt)}${
                pendingOfflineCount > 0 ? ` · ${pendingOfflineCount} queued` : ""
              }`
            : `${pendingOfflineCount} attendance update${
                pendingOfflineCount === 1 ? "" : "s"
              } waiting to sync`}
        </Text>
      </View>

      {isOnline ? (
        <Pressable
          style={styles.syncBtn}
          onPress={() => void refreshAll()}
          disabled={syncing}
        >
          <RefreshCw size={13} color={Colors.accent} />
          <Text style={styles.syncText}>Sync</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  offlineBar: {
    backgroundColor: Colors.warnTint,
    borderColor: "#FCD34D",
  },
  queueBar: {
    backgroundColor: Colors.accentTint,
    borderColor: "#A7D7C5",
  },
  left: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  text: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  offlineText: {
    color: Colors.warn,
  },
  queueText: {
    color: Colors.accent,
  },
  syncBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    backgroundColor: Colors.white,
  },
  syncText: {
    fontSize: 11,
    fontWeight: "700",
    color: Colors.accent,
  },
});
