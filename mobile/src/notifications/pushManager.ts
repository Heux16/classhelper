import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { api } from "../api/client";

const PUSH_TOKEN_CACHE_KEY = "classhelper_expo_push_token_v1";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

export async function configureAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== "android") return;

  await Notifications.setNotificationChannelAsync("deadlines", {
    name: "Deadlines & Assignments",
    description: "Upcoming deadline reminders, new Classroom work, and due-date changes.",
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 200, 120, 200],
    lightColor: "#0F6B54",
    sound: "default",
  });

  await Notifications.setNotificationChannelAsync("morning-brief", {
    name: "Morning Brief",
    description: "Daily 8:15 AM summary of today's classes, rooms, and deadlines.",
    importance: Notifications.AndroidImportance.DEFAULT,
    lightColor: "#0F6B54",
    sound: "default",
  });

  await Notifications.setNotificationChannelAsync("attendance-nudge", {
    name: "Evening Attendance Nudge",
    description: "6:30 PM reminder if any of today's classes are unmarked.",
    importance: Notifications.AndroidImportance.HIGH,
    lightColor: "#B45309",
    sound: "default",
  });

  await Notifications.setNotificationChannelAsync("general", {
    name: "General Updates",
    description: "Course announcements, materials, and sync notifications.",
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: "default",
  });
}

export async function registerForMobilePushNotifications(): Promise<{
  ok: boolean;
  token: string | null;
  reason?: string;
}> {
  await configureAndroidNotificationChannels();

  if (!Device.isDevice) {
    return {
      ok: false,
      token: null,
      reason: "Native push notifications require a physical Android or iOS device.",
    };
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== "granted") {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  if (finalStatus !== "granted") {
    return {
      ok: false,
      token: null,
      reason: "Notification permission was denied. Enable notifications in Android Settings.",
    };
  }

  const projectId =
    (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ||
    Constants.easConfig?.projectId;

  try {
    const tokenResp = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined
    );
    const token = tokenResp.data;
    await api.registerMobilePushToken({
      token,
      platform: Platform.OS === "ios" ? "ios" : "android",
      device_name: Device.modelName || Device.deviceName || Platform.OS,
    });
    await AsyncStorage.setItem(PUSH_TOKEN_CACHE_KEY, token);
    return { ok: true, token };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : "Could not register native push token. Make sure EAS projectId and Firebase google-services.json are configured.";
    return { ok: false, token: null, reason: msg };
  }
}

export async function unregisterMobilePushNotifications(): Promise<void> {
  try {
    const savedToken = await AsyncStorage.getItem(PUSH_TOKEN_CACHE_KEY);
    await api.unregisterMobilePushToken(savedToken);
    await AsyncStorage.removeItem(PUSH_TOKEN_CACHE_KEY);
  } catch {
    // ignore network/storage errors during logout
  }
}

export async function getSavedMobilePushToken(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(PUSH_TOKEN_CACHE_KEY);
  } catch {
    return null;
  }
}
