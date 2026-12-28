import React from "react";
import { Platform } from "react-native";
import type { WidgetSummaryResponse } from "../api/types";
import { saveCachedWidgetSummary } from "../storage/offlineStore";
import { AttendanceWatchWidget } from "./AttendanceWatchWidget";
import { NextDeadlinesWidget } from "./NextDeadlinesWidget";
import { TodayScheduleWidget } from "./TodayScheduleWidget";
import { WeekCalendarWidget } from "./WeekCalendarWidget";

export async function refreshAllAndroidWidgets(
  summary: WidgetSummaryResponse | null
): Promise<void> {
  if (summary) {
    await saveCachedWidgetSummary(summary);
  }
  if (Platform.OS !== "android") return;

  try {
    const { requestWidgetUpdate } = await import("react-native-android-widget");
    await Promise.allSettled([
      requestWidgetUpdate({
        widgetName: "WeekCalendar",
        renderWidget: () => React.createElement(WeekCalendarWidget, { data: summary }),
      }),
      requestWidgetUpdate({
        widgetName: "TodaySchedule",
        renderWidget: () => React.createElement(TodayScheduleWidget, { data: summary }),
      }),
      requestWidgetUpdate({
        widgetName: "NextDeadlines",
        renderWidget: () => React.createElement(NextDeadlinesWidget, { data: summary }),
      }),
      requestWidgetUpdate({
        widgetName: "AttendanceWatch",
        renderWidget: () => React.createElement(AttendanceWatchWidget, { data: summary }),
      }),
    ]);
  } catch {
    // Ignore when running outside an Android dev/release build (e.g. web/Expo Go)
  }
}
