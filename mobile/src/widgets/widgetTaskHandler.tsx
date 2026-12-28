import React from "react";
import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import { api, getStoredSessionToken } from "../api/client";
import type { AttendanceStatus, WidgetSummaryResponse } from "../api/types";
import {
  applyAttendanceToWidgetSummary,
  enqueueAttendanceAction,
  loadCachedWidgetSummary,
  saveCachedWidgetSummary,
} from "../storage/offlineStore";
import { toLocalIso } from "../utils/time";
import { AttendanceWatchWidget } from "./AttendanceWatchWidget";
import { NextDeadlinesWidget } from "./NextDeadlinesWidget";
import { TodayScheduleWidget } from "./TodayScheduleWidget";
import { WeekCalendarWidget } from "./WeekCalendarWidget";

async function fetchOrLoadWidgetData(): Promise<WidgetSummaryResponse | null> {
  const token = await getStoredSessionToken();
  if (token) {
    try {
      const fresh = await api.getWidgetSummary(toLocalIso(), "current");
      await saveCachedWidgetSummary(fresh);
      return fresh;
    } catch {
      // Offline or transient failure — gracefully fall back to cached snapshot
    }
  }
  return loadCachedWidgetSummary();
}

function renderByName(name: string, data: WidgetSummaryResponse | null): React.JSX.Element {
  switch (name) {
    case "WeekCalendar":
      return <WeekCalendarWidget data={data} />;
    case "TodaySchedule":
      return <TodayScheduleWidget data={data} />;
    case "NextDeadlines":
      return <NextDeadlinesWidget data={data} />;
    case "AttendanceWatch":
      return <AttendanceWatchWidget data={data} />;
    default:
      return <WeekCalendarWidget data={data} />;
  }
}

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetInfo, widgetAction, clickAction, clickActionData } = props;

  if (widgetAction === "WIDGET_DELETED") {
    return;
  }

  if (widgetAction === "WIDGET_CLICK" && clickAction === "MARK_ATTENDANCE" && clickActionData) {
    const classDate = String(clickActionData.class_date || toLocalIso());
    const sessionKey = String(clickActionData.session_key || "");
    const timetableSlotId =
      typeof clickActionData.timetable_slot_id === "number"
        ? clickActionData.timetable_slot_id
        : null;
    const extraClassId =
      typeof clickActionData.extra_class_id === "number" ? clickActionData.extra_class_id : null;
    const nextStatus = (clickActionData.status ?? null) as AttendanceStatus | null;

    if (sessionKey && (timetableSlotId !== null || extraClassId !== null)) {
      // Optimistically update cached widget data first
      const cached = await loadCachedWidgetSummary();
      const optimistic = applyAttendanceToWidgetSummary(cached, sessionKey, nextStatus);
      if (optimistic) {
        await saveCachedWidgetSummary(optimistic);
        props.renderWidget(renderByName(widgetInfo.widgetName, optimistic));
      }

      try {
        await api.upsertAttendance({
          class_date: classDate,
          timetable_slot_id: timetableSlotId,
          extra_class_id: extraClassId,
          status: nextStatus,
        });
        const fresh = await fetchOrLoadWidgetData();
        props.renderWidget(renderByName(widgetInfo.widgetName, fresh));
        return;
      } catch {
        // Offline: queue action so the app syncs it automatically once back online
        await enqueueAttendanceAction({
          session_key: sessionKey,
          class_date: classDate,
          timetable_slot_id: timetableSlotId,
          extra_class_id: extraClassId,
          status: nextStatus,
        });
        return;
      }
    }
  }

  // WIDGET_ADDED, WIDGET_UPDATE, WIDGET_RESIZED, or REFRESH click
  const cached = await loadCachedWidgetSummary();
  if (cached) {
    props.renderWidget(renderByName(widgetInfo.widgetName, cached));
  }
  const fresh = await fetchOrLoadWidgetData();
  props.renderWidget(renderByName(widgetInfo.widgetName, fresh));
}
