import React from "react";
import { FlexWidget, TextWidget, type HexColor } from "react-native-android-widget";
import type { CourseAttendanceSummary, WidgetSummaryResponse } from "../api/types";

function badgeForStatus(status: string): { bg: HexColor; fg: HexColor } {
  if (status === "danger") return { bg: "#FEF2F2", fg: "#B91C1C" };
  if (status === "borderline") return { bg: "#FFFBEB", fg: "#B45309" };
  if (status === "safe") return { bg: "#E6F2EE", fg: "#0F6B54" };
  return { bg: "#EEF1EC", fg: "#52625D" };
}

function shortGuidance(item: CourseAttendanceSummary): string {
  const m = item.by_sessions;
  if (m.held === 0) return "No logs yet";
  if (m.status === "danger") return `Need ${m.need_to_attend} more`;
  if (m.safe_to_miss > 0) return `Can miss ${m.safe_to_miss}`;
  return "On 75% line";
}

export function AttendanceWatchWidget({ data }: { data: WidgetSummaryResponse | null }) {
  const overall = data?.attendance?.overall_by_sessions;
  const courses = (data?.attendance?.courses ?? []).slice(0, 4);
  const overallPct =
    overall?.percentage !== null && overall?.percentage !== undefined
      ? `${overall.percentage.toFixed(1)}%`
      : "—";
  const overallTone = badgeForStatus(overall?.status || "none");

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
            text="75% Attendance"
            style={{ fontSize: 13, fontWeight: "700", color: "#14211D" }}
          />
          <TextWidget
            text={
              data
                ? data.attendance.low_count > 0
                  ? `${data.attendance.low_count} subject${
                      data.attendance.low_count === 1 ? "" : "s"
                    } below 75%`
                  : "All tracked subjects safe"
                : "Sign in to track"
            }
            style={{
              fontSize: 10,
              color: data && data.attendance.low_count > 0 ? "#B91C1C" : "#52625D",
            }}
          />
        </FlexWidget>

        <FlexWidget style={{ flexDirection: "row", alignItems: "center" }}>
          <TextWidget
            text={overallPct}
            style={{
              fontSize: 12,
              fontWeight: "700",
              color: overallTone.fg,
              backgroundColor: overallTone.bg,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              marginRight: 6,
            }}
          />
          <FlexWidget
            style={{
              backgroundColor: "#E6F2EE",
              borderRadius: 999,
              paddingHorizontal: 7,
              paddingVertical: 3,
            }}
            clickAction="REFRESH"
          >
            <TextWidget text="↻" style={{ fontSize: 11, fontWeight: "700", color: "#0F6B54" }} />
          </FlexWidget>
        </FlexWidget>
      </FlexWidget>

      {courses.length === 0 ? (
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
            text={data ? "Log classes in Schedule to track 75%." : "Open ClassHelper to sign in"}
            style={{ fontSize: 11, color: "#52625D", textAlign: "center" }}
          />
        </FlexWidget>
      ) : (
        <FlexWidget style={{ flex: 1, width: "match_parent", flexDirection: "column" }}>
          {courses.map((course) => {
            const m = course.by_sessions;
            const tone = badgeForStatus(m.status);
            const pctText = m.percentage !== null ? `${Math.round(m.percentage)}%` : "—";
            return (
              <FlexWidget
                key={course.course_id}
                style={{
                  width: "match_parent",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  backgroundColor: "#FFFFFF",
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: "#D9E0DB",
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  marginBottom: 5,
                }}
              >
                <FlexWidget style={{ flex: 1, flexDirection: "column", marginRight: 6 }}>
                  <TextWidget
                    text={course.course_name}
                    maxLines={1}
                    truncate="END"
                    style={{ fontSize: 11, fontWeight: "700", color: "#14211D" }}
                  />
                  <TextWidget
                    text={`${m.attended}/${m.held} · ${shortGuidance(course)}`}
                    maxLines={1}
                    truncate="END"
                    style={{ fontSize: 9, color: "#52625D" }}
                  />
                </FlexWidget>

                <TextWidget
                  text={pctText}
                  style={{
                    fontSize: 10,
                    fontWeight: "700",
                    color: tone.fg,
                    backgroundColor: tone.bg,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: 6,
                  }}
                />
              </FlexWidget>
            );
          })}
        </FlexWidget>
      )}
    </FlexWidget>
  );
}
