import * as Notifications from "expo-notifications";
import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ClassHelperProvider, useClassHelper } from "../src/context/ClassHelperContext";
import { Colors } from "../src/theme/tokens";

function AuthGate({ children }: { children: React.ReactNode }) {
  const { bootstrapping, isAuthenticated } = useClassHelper();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (bootstrapping) return;
    const firstSegment = segments[0];
    const inAuthFlow = firstSegment === "sign-in" || firstSegment === "auth";

    if (!isAuthenticated && !inAuthFlow) {
      router.replace("/sign-in");
    } else if (isAuthenticated && firstSegment === "sign-in") {
      router.replace("/(tabs)");
    }
  }, [bootstrapping, isAuthenticated, segments, router]);

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as
        | { kind?: string; entity_type?: string }
        | undefined;
      if (!isAuthenticated) return;
      if (data?.kind === "attendance_nudge" || data?.kind === "morning_brief") {
        router.push("/(tabs)/schedule");
      } else if (
        data?.kind === "deadline_reminder" ||
        data?.kind === "new_assignment" ||
        data?.kind === "deadline_changed"
      ) {
        router.push("/(tabs)/deadlines");
      } else {
        router.push("/(tabs)/updates");
      }
    });
    return () => sub.remove();
  }, [isAuthenticated, router]);

  if (bootstrapping) {
    return (
      <View style={styles.loader}>
        <ActivityIndicator size="large" color={Colors.accent} />
      </View>
    );
  }

  return <>{children}</>;
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ClassHelperProvider>
          <StatusBar style="dark" />
          <AuthGate>
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: Colors.bgCanvas },
              }}
            >
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="sign-in" />
              <Stack.Screen name="auth/callback" />
            </Stack>
          </AuthGate>
        </ClassHelperProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Colors.bgCanvas,
  },
  loader: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.bgCanvas,
  },
});
