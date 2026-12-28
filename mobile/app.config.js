const fs = require("fs");
const path = require("path");

const googleServicesPath = path.resolve(__dirname, "google-services.json");
const hasGoogleServices =
  Boolean(process.env.GOOGLE_SERVICES_JSON) || fs.existsSync(googleServicesPath);

/** @type {import('expo/config').ExpoConfig} */
module.exports = {
  owner: "heux",
  name: "ClassHelper",
  slug: "classhelper",
  scheme: "classhelper",
  version: "1.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "light",
  ios: {
    supportsTablet: true,
    bundleIdentifier: "com.classhelper.app",
  },
  android: {
    package: "com.classhelper.app",
    adaptiveIcon: {
      backgroundColor: "#0F6B54",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    ...(hasGoogleServices
      ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON || "./google-services.json" }
      : {}),
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: false,
        data: [{ scheme: "classhelper" }],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  plugins: [
    "expo-router",
    "expo-image",
    "expo-secure-store",
    "expo-web-browser",
    [
      "expo-notifications",
      {
        color: "#0F6B54",
        defaultChannel: "deadlines",
      },
    ],
    [
      "expo-image-picker",
      {
        photosPermission:
          "Allow ClassHelper to select holiday calendar images for automatic date extraction.",
        cameraPermission:
          "Allow ClassHelper to photograph printed holiday calendars for automatic date extraction.",
      },
    ],
    [
      "react-native-android-widget",
      {
        widgets: [
          {
            name: "WeekCalendar",
            label: "ClassHelper · Full Week Calendar",
            description:
              "7-day Mon–Sun academic calendar showing classes, deadlines, exams, holidays, and crunch days.",
            minWidth: "320dp",
            minHeight: "180dp",
            targetCellWidth: 5,
            targetCellHeight: 3,
            resizeMode: "horizontal|vertical",
            updatePeriodMillis: 1800000,
          },
          {
            name: "TodaySchedule",
            label: "ClassHelper · Today's Classes",
            description:
              "Today's timetable with rooms and 1-tap Present / Absent attendance logging.",
            minWidth: "250dp",
            minHeight: "140dp",
            targetCellWidth: 4,
            targetCellHeight: 2,
            resizeMode: "horizontal|vertical",
            updatePeriodMillis: 1800000,
          },
          {
            name: "NextDeadlines",
            label: "ClassHelper · Next Deadlines",
            description: "Overdue and upcoming assignments, exams, quizzes, and vivas.",
            minWidth: "250dp",
            minHeight: "140dp",
            targetCellWidth: 4,
            targetCellHeight: 2,
            resizeMode: "horizontal|vertical",
            updatePeriodMillis: 1800000,
          },
          {
            name: "AttendanceWatch",
            label: "ClassHelper · 75% Attendance",
            description:
              "Track overall and per-subject 75% attendance with safe-to-miss or must-attend counts.",
            minWidth: "250dp",
            minHeight: "140dp",
            targetCellWidth: 4,
            targetCellHeight: 2,
            resizeMode: "horizontal|vertical",
            updatePeriodMillis: 1800000,
          },
        ],
      },
    ],
  ],
  extra: {
    apiBaseUrl:
      process.env.EXPO_PUBLIC_API_BASE_URL || "https://frontend-seven-psi-67.vercel.app",
    router: {
      origin: false,
    },
    eas: {
      projectId: "15f6b4da-6d07-419e-9ebd-9925e7461702",
    },
  },
};
