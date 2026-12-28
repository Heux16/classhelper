import React from "react";
import { FlexWidget, TextWidget, type HexColor } from "react-native-android-widget";
import type { ScheduleSession, WidgetSummaryResponse } from "../api/types";
import { COURSE_SWATCHES } from "../theme/tokens";
import { formatClock } from "../utils/time";

function courseHex(index: number | null | undefined): HexColor {
  const idx = Math.abs(index ?? 0) % COURSE_SWATCHES.length;
  return COURSE_SWATCHES[idx] as HexColor;
}

function SessionRow({
  session,
  classDate,
}: {
  session: ScheduleSession;
  classDate: string;
}) {
  const isPresent = session.attendance_status === "present";
  const isAbsent = session.attendance_status === "absent";
  const isCancelled = session.attendance_status === "cancelled";

  return (
    <FlexWidget
      style={{
        width: "match_parent",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        backgroundColor: "#FFFFFF",
        borderRadius: 10,
        borderWidth: 1,
        borderColor: "#D9E0DB",
        borderLeftWidth: 3,
        borderLeftColor: courseHex(session.course_color_index),
        paddingHorizontal: 8,
        paddingVertical: 6,
        marginBottom: 6,
      }}
    >
      <FlexWidget
        style={{ flex: 1, flexDirection: "column", marginRight: 6 }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: "classhelper:///schedule" }}
      >
        <TextWidget
          text={session.course_name}
          maxLines={1}
          truncate="END"
          style={{
            fontSize: 11,
            fontWeight: "700",
            color: "#14211D",
          }}
        />
        <TextWidget
          text={`${formatClock(session.start_time)}–${formatClock(session.end_time)}${
            session.room ? ` · ${session.room}` : ""
          }${isCancelled ? " · Cancelled" : ""}`}
          maxLines={1}
          truncate="END"
          style={{
            fontSize: 9,
            color: "#52625D",
          }}
        />
      </FlexWidget>

      <FlexWidget style={{ flexDirection: "row", alignItems: "center" }}>
        <FlexWidget
          style={{
            backgroundColor: isPresent ? "#0F6B54" : "#E6F2EE",
            borderRadius: 8,
            paddingHorizontal: 8,
            paddingVertical: 4,
            marginRight: 4,
          }}
          clickAction="MARK_ATTENDANCE"
          clickActionData={{
            session_key: session.session_key,
            class_date: classDate,
            timetable_slot_id: session.timetable_slot_id,
            extra_class_id: session.extra_class_id,
            status: isPresent ? null : "present",
          }}
        >
          <TextWidget
            text="✓"
            style={{
              fontSize: 11,
              fontWeight: "700",
              color: isPresent ? "#FFFFFF" : "#0F6B54",
            }}
          />
        </FlexWidget>

        <FlexWidget
          style={{
            backgroundColor: isAbsent ? "#B91C1C" : "#FEF2F2",
            borderRadius: 8,
            paddingHorizontal: 8,
            paddingVertical: 4,
          }}
          clickAction="MARK_ATTENDANCE"
          clickActionData={{
            session_key: session.session_key,
            class_date: classDate,
            timetable_slot_id: session.timetable_slot_id,
            extra_class_id: session.extra_class_id,
            status: isAbsent ? null : "absent",
          }}
        >
          <TextWidget
            text="✕"
            style={{
              fontSize: 11,
              fontWeight: "700",
              color: isAbsent ? "#FFFFFF" : "#B91C1C",
            }}
          />
        </FlexWidget>
      </FlexWidget>
    </FlexWidget>
  );
}

export function TodayScheduleWidget({ data }: { data: WidgetSummaryResponse | null }) {
  const today = data?.today;
  const activeSessions = (today?.sessions ?? []).filter((s) => !s.is_holiday_skipped);
  const shown = activeSessions.slice(0, 4);
  const extraCount = Math.max(0, activeSessions.length - shown.length);

  return (
    <FlexWidget
      style={{
        width: "match_parent",
        height: "match_parent",
        flexDirection: "column",
        backgroundColor: "#F7F8F5",
        borderRadius: 16,
        borderWidth: 1,
        borderColor: "#D9E0DB",
        padding: 10,
      }}
      clickAction="OPEN_URI"
      clickActionData={{ uri: "classhelper:///schedule" }}
    >
      <FlexWidget
        style={{
          width: "match_parent",
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 8,
        }}
      >
        <FlexWidget style={{ flexDirection: "column" }}>
          <TextWidget
            text={today ? `Today · ${today.day_name}` : "Today's Classes"}
            style={{ fontSize: 13, fontWeight: "700", color: "#14211D" }}
          />
          <TextWidget
            text={
              today?.holiday
                ? `Holiday: ${today.holiday.name}`
                : `${activeSessions.length} class${activeSessions.length === 1 ? "" : "es"} scheduled`
            }
            style={{
              fontSize: 10,
              color: today?.holiday ? "#B45309" : "#52625D",
            }}
          />
        </FlexWidget>

        <FlexWidget
          style={{
            backgroundColor: "#E6F2EE",
            borderRadius: 999,
            paddingHorizontal: 8,
            paddingVertical: 4,
          }}
          clickAction="REFRESH"
        >
          <TextWidget text="↻" style={{ fontSize: 11, fontWeight: "700", color: "#0F6B54" }} />
        </FlexWidget>
      </FlexWidget>

      {shown.length === 0 ? (
        <FlexWidget
          style={{
            flex: 1,
            width: "match_parent",
            justifyContent: "center",
            alignItems: "center",
            backgroundColor: "#FFFFFF",
            borderRadius: 10,
            borderWidth: 1,
            borderColor: "#D9E0DB",
            padding: 10,
          }}
        >
          <TextWidget
            text={
              !data
                ? "Open ClassHelper to sign in"
                : today?.holiday
                  ? `No regular classes — ${today.holiday.name}`
                  : "No classes scheduled today"
            }
            style={{ fontSize: 11, color: "#52625D", textAlign: "center" }}
          />
        </FlexWidget>
      ) : (
        <FlexWidget style={{ flex: 1, width: "match_parent", flexDirection: "column" }}>
          {shown.map((session) => (
            <SessionRow
              key={session.session_key}
              session={session}
              classDate={today?.date || data?.today_date || ""}
            />
          ))}
          {extraCount > 0 ? (
            <TextWidget
              text={`+${extraCount} more class${extraCount === 1 ? "" : "es"}`}
              style={{ fontSize: 9, color: "#52625D" }}
            />
          ) : null}
        </FlexWidget>
      )}
    </FlexWidget>
  );
}
