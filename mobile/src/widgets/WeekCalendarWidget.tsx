import React from "react";
import { FlexWidget, TextWidget, type HexColor } from "react-native-android-widget";
import type { WidgetSummaryResponse, WidgetWeekDay } from "../api/types";
import { COURSE_SWATCHES } from "../theme/tokens";
import { abbreviateCourse, formatCompactClock } from "../utils/time";

function courseHex(index: number | null | undefined): HexColor {
  const idx = Math.abs(index ?? 0) % COURSE_SWATCHES.length;
  return COURSE_SWATCHES[idx] as HexColor;
}

function DayColumn({ day }: { day: WidgetWeekDay }) {
  const isToday = day.is_today;
  const visibleClasses = day.classes.slice(0, 3);
  const visibleDeadlines = day.deadlines.filter((d) => !d.is_done).slice(0, 2);
  const overflowCount =
    Math.max(0, day.classes.length - visibleClasses.length) +
    Math.max(0, day.deadlines.filter((d) => !d.is_done).length - visibleDeadlines.length);

  return (
    <FlexWidget
      style={{
        flex: 1,
        height: "match_parent",
        flexDirection: "column",
        backgroundColor: isToday ? "#E6F2EE" : "#FFFFFF",
        borderRadius: 8,
        borderWidth: 1,
        borderColor: isToday ? "#0F6B54" : "#D9E0DB",
        padding: 4,
        marginHorizontal: 2,
      }}
      clickAction="OPEN_URI"
      clickActionData={{ uri: `classhelper:///?date=${day.date}` }}
    >
      {/* Day header */}
      <FlexWidget
        style={{
          width: "match_parent",
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 4,
        }}
      >
        <TextWidget
          text={day.day_short}
          style={{
            fontSize: 9,
            fontWeight: "600",
            color: isToday ? "#0F6B54" : "#52625D",
          }}
        />
        <TextWidget
          text={String(day.day_number)}
          style={{
            fontSize: 10,
            fontWeight: "700",
            color: isToday ? "#FFFFFF" : "#14211D",
            backgroundColor: isToday ? "#0F6B54" : "#EEF1EC",
            paddingHorizontal: 4,
            paddingVertical: 1,
            borderRadius: 6,
          }}
        />
      </FlexWidget>

      {/* Crunch badge */}
      {day.crunch_day ? (
        <TextWidget
          text="Crunch"
          style={{
            fontSize: 8,
            fontWeight: "700",
            color: "#B45309",
            backgroundColor: "#FFFBEB",
            paddingHorizontal: 3,
            paddingVertical: 1,
            borderRadius: 4,
            marginBottom: 3,
          }}
        />
      ) : null}

      {/* Holiday pill */}
      {day.holiday ? (
        <FlexWidget
          style={{
            width: "match_parent",
            backgroundColor: "#FFFBEB",
            borderRadius: 4,
            borderWidth: 1,
            borderColor: "#F59E0B",
            paddingHorizontal: 3,
            paddingVertical: 2,
            marginBottom: 3,
          }}
        >
          <TextWidget
            text={abbreviateCourse(day.holiday.name, 9)}
            maxLines={1}
            truncate="END"
            style={{
              fontSize: 8,
              fontWeight: "700",
              color: "#B45309",
            }}
          />
        </FlexWidget>
      ) : null}

      {/* Deadlines / Exams */}
      {visibleDeadlines.map((dl) => {
        const urgent = dl.derived_status === "missing";
        return (
          <FlexWidget
            key={`dl-${dl.id}`}
            style={{
              width: "match_parent",
              backgroundColor: urgent ? "#FEF2F2" : "#FFFBEB",
              borderRadius: 4,
              borderLeftWidth: 2,
              borderLeftColor: urgent ? "#B91C1C" : "#B45309",
              paddingHorizontal: 3,
              paddingVertical: 2,
              marginBottom: 2,
            }}
          >
            <TextWidget
              text={dl.title}
              maxLines={1}
              truncate="END"
              style={{
                fontSize: 8,
                fontWeight: "700",
                color: urgent ? "#B91C1C" : "#92400E",
              }}
            />
          </FlexWidget>
        );
      })}

      {/* Scheduled Classes */}
      {visibleClasses.map((cls) => (
        <FlexWidget
          key={cls.session_key}
          style={{
            width: "match_parent",
            backgroundColor: "#F7F8F5",
            borderRadius: 4,
            borderLeftWidth: 2,
            borderLeftColor: courseHex(cls.course_color_index),
            paddingHorizontal: 3,
            paddingVertical: 2,
            marginBottom: 2,
          }}
        >
          <TextWidget
            text={`${formatCompactClock(cls.start_time)} ${abbreviateCourse(cls.course_name, 7)}`}
            maxLines={1}
            truncate="END"
            style={{
              fontSize: 8,
              fontWeight: "500",
              color: "#14211D",
            }}
          />
        </FlexWidget>
      ))}

      {overflowCount > 0 ? (
        <TextWidget
          text={`+${overflowCount} more`}
          style={{
            fontSize: 8,
            color: "#52625D",
            marginTop: 1,
          }}
        />
      ) : null}

      {!day.holiday && visibleClasses.length === 0 && visibleDeadlines.length === 0 ? (
        <TextWidget
          text="Free"
          style={{
            fontSize: 8,
            color: "#74847F",
            marginTop: 4,
          }}
        />
      ) : null}
    </FlexWidget>
  );
}

export function WeekCalendarWidget({ data }: { data: WidgetSummaryResponse | null }) {
  const days = data?.week?.days ?? [];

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
      clickAction="OPEN_APP"
    >
      {/* Header */}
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
            text="Week Calendar"
            style={{
              fontSize: 13,
              fontWeight: "700",
              color: "#14211D",
            }}
          />
          <TextWidget
            text={data?.week?.label || "Open ClassHelper to sync"}
            style={{
              fontSize: 10,
              color: "#52625D",
            }}
          />
        </FlexWidget>

        <FlexWidget
          style={{
            backgroundColor: "#E6F2EE",
            borderRadius: 999,
            paddingHorizontal: 10,
            paddingVertical: 4,
          }}
          clickAction="REFRESH"
        >
          <TextWidget
            text="↻ Sync"
            style={{
              fontSize: 10,
              fontWeight: "700",
              color: "#0F6B54",
            }}
          />
        </FlexWidget>
      </FlexWidget>

      {days.length === 0 ? (
        <FlexWidget
          style={{
            flex: 1,
            width: "match_parent",
            justifyContent: "center",
            alignItems: "center",
            backgroundColor: "#FFFFFF",
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "#D9E0DB",
            padding: 12,
          }}
        >
          <TextWidget
            text="Sign in to ClassHelper to load your weekly timetable & deadlines."
            style={{
              fontSize: 11,
              color: "#52625D",
              textAlign: "center",
            }}
          />
        </FlexWidget>
      ) : (
        <FlexWidget
          style={{
            flex: 1,
            width: "match_parent",
            flexDirection: "row",
          }}
        >
          {days.map((day) => (
            <DayColumn key={day.date} day={day} />
          ))}
        </FlexWidget>
      )}
    </FlexWidget>
  );
}
