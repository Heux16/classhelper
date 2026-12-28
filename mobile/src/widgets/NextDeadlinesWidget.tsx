import React from "react";
import { FlexWidget, TextWidget, type HexColor } from "react-native-android-widget";
import type { WidgetDeadlineItem, WidgetSummaryResponse } from "../api/types";
import { formatCountdown } from "../utils/time";

function statusTone(item: WidgetDeadlineItem): {
  bg: HexColor;
  text: HexColor;
  border: HexColor;
} {
  if (item.derived_status === "missing") {
    return { bg: "#FEF2F2", text: "#B91C1C", border: "#B91C1C" };
  }
  if (
    item.derived_status === "due_soon" ||
    item.work_type === "EXAM" ||
    item.work_type === "VIVA"
  ) {
    return { bg: "#FFFBEB", text: "#B45309", border: "#B45309" };
  }
  return { bg: "#E6F2EE", text: "#0F6B54", border: "#0F6B54" };
}

export function NextDeadlinesWidget({ data }: { data: WidgetSummaryResponse | null }) {
  const items = (data?.deadlines ?? []).slice(0, 4);
  const nowMs = Date.now();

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
      clickActionData={{ uri: "classhelper:///deadlines" }}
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
            text="Next Deadlines"
            style={{ fontSize: 13, fontWeight: "700", color: "#14211D" }}
          />
          <TextWidget
            text={
              data
                ? `${data.deadlines.length} pending item${data.deadlines.length === 1 ? "" : "s"}`
                : "Sign in to load deadlines"
            }
            style={{ fontSize: 10, color: "#52625D" }}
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

      {items.length === 0 ? (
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
            text={data ? "All caught up! No pending deadlines." : "Open ClassHelper to connect"}
            style={{ fontSize: 11, color: "#52625D", textAlign: "center" }}
          />
        </FlexWidget>
      ) : (
        <FlexWidget style={{ flex: 1, width: "match_parent", flexDirection: "column" }}>
          {items.map((item) => {
            const tone = statusTone(item);
            return (
              <FlexWidget
                key={item.id}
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
                  borderLeftColor: tone.border,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  marginBottom: 5,
                }}
              >
                <FlexWidget style={{ flex: 1, flexDirection: "column", marginRight: 6 }}>
                  <TextWidget
                    text={item.title}
                    maxLines={1}
                    truncate="END"
                    style={{ fontSize: 11, fontWeight: "700", color: "#14211D" }}
                  />
                  <TextWidget
                    text={item.course_name}
                    maxLines={1}
                    truncate="END"
                    style={{ fontSize: 9, color: "#52625D" }}
                  />
                </FlexWidget>

                <TextWidget
                  text={formatCountdown(item.due_at, nowMs)}
                  style={{
                    fontSize: 9,
                    fontWeight: "700",
                    color: tone.text,
                    backgroundColor: tone.bg,
                    paddingHorizontal: 6,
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
