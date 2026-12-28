import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  LayoutGrid,
  Settings2,
  WifiOff,
} from "lucide-react-native";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  getApiBaseUrl,
  getMobileGoogleLoginUrl,
  setApiBaseUrlOverride,
} from "../src/api/client";
import { useClassHelper } from "../src/context/ClassHelperContext";
import { Colors, Radius } from "../src/theme/tokens";

WebBrowser.maybeCompleteAuthSession();

export default function SignInScreen() {
  const router = useRouter();
  const { completeMobileLogin } = useClassHelper();
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverUrl, setServerUrl] = useState("");

  useEffect(() => {
    void getApiBaseUrl().then(setServerUrl);
  }, []);

  const handleSaveServer = async () => {
    const saved = await setApiBaseUrlOverride(serverUrl);
    setServerUrl(saved);
    setShowServerConfig(false);
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setLoading(true);
    try {
      const redirectUri = Linking.createURL("auth/callback");
      const authUrl = await getMobileGoogleLoginUrl(redirectUri);
      const result = await WebBrowser.openAuthSessionAsync(authUrl, redirectUri);

      if (result.type === "success" && result.url) {
        const parsed = Linking.parse(result.url);
        const token =
          typeof parsed.queryParams?.token === "string" ? parsed.queryParams.token : null;
        const authError =
          typeof parsed.queryParams?.auth_error === "string"
            ? parsed.queryParams.auth_error
            : null;

        if (authError) {
          const email =
            typeof parsed.queryParams?.email === "string" ? parsed.queryParams.email : "";
          if (authError === "domain_not_allowed") {
            setErrorMsg(
              `Please sign in with your college (.edu.in) Google account${
                email ? ` (tried ${email})` : ""
              }.`
            );
          } else {
            setErrorMsg(`Sign-in failed (${authError}). Please try again.`);
          }
          return;
        }

        if (token) {
          await completeMobileLogin(token);
          router.replace("/(tabs)");
          return;
        }
        setErrorMsg("Sign-in did not return a session token.");
      } else if (result.type !== "cancel" && result.type !== "dismiss") {
        setErrorMsg("Authentication browser could not complete sign-in.");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not reach ClassHelper server."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandRow}>
          <View style={styles.logoMark}>
            <Text style={styles.logoGlyph}>C</Text>
          </View>
          <View>
            <Text style={styles.brandTitle}>ClassHelper</Text>
            <Text style={styles.brandSubtitle}>Academic Ledger for Android</Text>
          </View>
        </View>

        <Text style={styles.heroTitle}>
          Every deadline, weekly class, and 75% target—right on your home screen.
        </Text>
        <Text style={styles.heroBody}>
          Connect your college Google Classroom & Gmail account to unlock native Android
          widgets, instant offline timetable access, and FCM daily reminders.
        </Text>

        <View style={styles.featureList}>
          <View style={styles.featureRow}>
            <View style={styles.featureIcon}>
              <LayoutGrid size={18} color={Colors.accent} />
            </View>
            <View style={styles.featureCopy}>
              <Text style={styles.featureTitle}>4 Native Home-Screen Widgets</Text>
              <Text style={styles.featureDesc}>
                Full Week Calendar, Today’s Classes with 1-tap attendance, Deadlines & 75% Watch.
              </Text>
            </View>
          </View>

          <View style={styles.featureRow}>
            <View style={styles.featureIcon}>
              <WifiOff size={18} color={Colors.accent} />
            </View>
            <View style={styles.featureCopy}>
              <Text style={styles.featureTitle}>Offline Timetable & Attendance Queue</Text>
              <Text style={styles.featureDesc}>
                View classes & deadlines without internet; attendance taps auto-sync later.
              </Text>
            </View>
          </View>

          <View style={styles.featureRow}>
            <View style={styles.featureIcon}>
              <Bell size={18} color={Colors.accent} />
            </View>
            <View style={styles.featureCopy}>
              <Text style={styles.featureTitle}>Native Push Alerts (FCM)</Text>
              <Text style={styles.featureDesc}>
                8:15 AM Morning Brief, 6:30 PM Attendance Nudge, and deadline reminders.
              </Text>
            </View>
          </View>

          <View style={styles.featureRow}>
            <View style={styles.featureIcon}>
              <CalendarDays size={18} color={Colors.accent} />
            </View>
            <View style={styles.featureCopy}>
              <Text style={styles.featureTitle}>Holiday OCR & Gmail Faculty Tracking</Text>
              <Text style={styles.featureDesc}>
                Snap holiday schedules from camera/gallery and track exams from faculty emails.
              </Text>
            </View>
          </View>
        </View>

        {errorMsg ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        ) : null}

        <Pressable
          style={({ pressed }) => [
            styles.primaryBtn,
            pressed && styles.primaryBtnPressed,
            loading && styles.primaryBtnDisabled,
          ]}
          onPress={handleGoogleSignIn}
          disabled={loading}
        >
          {loading ? (
            <ActivityIndicator color={Colors.white} />
          ) : (
            <>
              <CheckCircle2 size={18} color={Colors.white} />
              <Text style={styles.primaryBtnText}>Connect Google Classroom</Text>
            </>
          )}
        </Pressable>

        <Pressable
          style={styles.serverToggle}
          onPress={() => setShowServerConfig((v) => !v)}
        >
          <Settings2 size={14} color={Colors.inkSecondary} />
          <Text style={styles.serverToggleText}>
            Server: {serverUrl.replace(/^https?:\/\//, "")}
          </Text>
        </Pressable>

        {showServerConfig ? (
          <View style={styles.serverCard}>
            <Text style={styles.serverLabel}>API Base URL (production or LAN dev)</Text>
            <TextInput
              style={styles.serverInput}
              value={serverUrl}
              onChangeText={setServerUrl}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="https://frontend-seven-psi-67.vercel.app"
              placeholderTextColor={Colors.inkMuted}
            />
            <Pressable style={styles.serverSaveBtn} onPress={handleSaveServer}>
              <Text style={styles.serverSaveText}>Save Server URL</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: Colors.bgCanvas,
  },
  container: {
    padding: 20,
    paddingTop: 28,
    paddingBottom: 36,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 24,
  },
  logoMark: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: Colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  logoGlyph: {
    color: Colors.white,
    fontSize: 22,
    fontWeight: "800",
  },
  brandTitle: {
    fontSize: 20,
    fontWeight: "800",
    color: Colors.inkPrimary,
  },
  brandSubtitle: {
    fontSize: 12,
    color: Colors.inkSecondary,
  },
  heroTitle: {
    fontSize: 26,
    lineHeight: 33,
    fontWeight: "800",
    color: Colors.inkPrimary,
    marginBottom: 10,
  },
  heroBody: {
    fontSize: 14,
    lineHeight: 21,
    color: Colors.inkSecondary,
    marginBottom: 22,
  },
  featureList: {
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 14,
    gap: 14,
    marginBottom: 20,
  },
  featureRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  featureIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: Colors.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  featureCopy: {
    flex: 1,
  },
  featureTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: Colors.inkPrimary,
    marginBottom: 2,
  },
  featureDesc: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.inkSecondary,
  },
  errorBox: {
    backgroundColor: Colors.dangerTint,
    borderWidth: 1,
    borderColor: "#FCA5A5",
    borderRadius: Radius.md,
    padding: 12,
    marginBottom: 14,
  },
  errorText: {
    color: Colors.danger,
    fontSize: 13,
    lineHeight: 18,
  },
  primaryBtn: {
    backgroundColor: Colors.accent,
    borderRadius: Radius.md,
    paddingVertical: 15,
    paddingHorizontal: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryBtnPressed: {
    backgroundColor: Colors.accentHover,
  },
  primaryBtnDisabled: {
    opacity: 0.7,
  },
  primaryBtnText: {
    color: Colors.white,
    fontSize: 15,
    fontWeight: "700",
  },
  serverToggle: {
    marginTop: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
  },
  serverToggleText: {
    fontSize: 12,
    color: Colors.inkSecondary,
  },
  serverCard: {
    marginTop: 8,
    backgroundColor: Colors.bgSheet,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.hairline,
    padding: 12,
    gap: 8,
  },
  serverLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: Colors.inkSecondary,
  },
  serverInput: {
    borderWidth: 1,
    borderColor: Colors.hairline,
    borderRadius: Radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: Colors.inkPrimary,
    backgroundColor: Colors.bgCanvas,
  },
  serverSaveBtn: {
    alignSelf: "flex-end",
    backgroundColor: Colors.accentTint,
    borderRadius: Radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  serverSaveText: {
    fontSize: 12,
    fontWeight: "700",
    color: Colors.accent,
  },
});
