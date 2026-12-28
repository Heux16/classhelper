import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useClassHelper } from "../../src/context/ClassHelperContext";
import { Colors } from "../../src/theme/tokens";

export default function AuthCallbackScreen() {
  const params = useLocalSearchParams<{ token?: string; auth_error?: string }>();
  const router = useRouter();
  const { completeMobileLogin } = useClassHelper();

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (typeof params.token === "string" && params.token.trim()) {
        await completeMobileLogin(params.token.trim());
        if (mounted) router.replace("/(tabs)");
      } else if (mounted) {
        router.replace("/sign-in");
      }
    })();
    return () => {
      mounted = false;
    };
  }, [params.token, completeMobileLogin, router]);

  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={Colors.accent} />
      <Text style={styles.text}>Signing you in to ClassHelper…</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.bgCanvas,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  text: {
    fontSize: 14,
    color: Colors.inkSecondary,
  },
});
