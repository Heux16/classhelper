import React from "react";
import {
  FlexWidget,
  ListWidget,
  TextWidget,
  type HexColor,
} from "react-native-android-widget";
import type { WidgetSummaryResponse, WidgetWeekDay } from "../api/types";
import { COURSE_SWATCHES } from "../theme/tokens";
import { abbreviateCourse, formatCompactClock } from "../utils/time";

function courseHex(index: number | null | undefined): HexColor {
  const idx = Math.abs(index ?? 0) % COURSE_SWATCHES.length;
  return COURSE_SWATCHES[idx] as HexColor;
}

function DayRow({ day }: { day: WidgetWeekDay }) {
  const isToday = day.is_today;
  const pendingDeadlines = day.deadlines.filter((d) => !d.is_done);
  const shownDeadlines = pendingDeadlines.slice(0, 1);
  const maxClasses = day.holiday ? 1 : shownDeadlines.length > 0 ? 2 : 3;
  const shownClasses = day.classes.slice(0, maxClasses);
  const overflowCount =
    Math.max(0, day.classes.length - shownClasses.length) +
    Math.max(0, pendingDeadlines.length - shownDeadlines.length);

  return (
    <FlexWidget
      style={{
        width: "match_parent",
        paddingBottom: 4,
      }}
    >
      <FlexWidget
        style={{
          width: "match_parent",
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: isToday ? "#E6F2EE" : "#FFFFFF",
          borderRadius: 10,
          borderWidth: 1,
          borderColor: isToday ? "#0F6B54" : "#D9E0DB",
          paddingHorizontal: 6,
          paddingVertical: 5,
        }}
        clickAction="OPEN_URI"
        clickActionData={{ uri: `classhelper:///?date=${day.date}` }}
      >
        {/* Horizontal Day + Date badge on left */}
        <FlexWidget
          style={{
            width: 54,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: isToday ? "#0F6B54" : "#EEF1EC",
            borderRadius: 7,
            paddingVertical: 4,
            paddingHorizontal: 4,
            marginRight: 6,
          }}
        >
          <TextWidget
            text={`${day.day_short} ${day.day_number}`}
            style={{
              fontSize: 10,
              fontWeight: "700",
              color: isToday ? "#FFFFFF" : "#14211D",
            }}
          />
        </FlexWidget>

        {/* Horizontal pills for holiday, deadlines, and classes */}
        <FlexWidget
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
          }}
        >
          {day.crunch_day ? (
            <TextWidget
              text="!"
              style={{
                fontSize: 9,
                fontWeight: "700",
                color: "#FFFFFF",
                backgroundColor: "#B45309",
                paddingHorizontal: 4,
                paddingVertical: 2,
                borderRadius: 4,
                marginRight: 4,
              }}
            />
          ) : null}

          {day.holiday ? (
            <FlexWidget
              style={{
                backgroundColor: "#FFFBEB",
                borderRadius: 5,
                borderWidth: 1,
                borderColor: "#F59E0B",
                paddingHorizontal: 5,
                paddingVertical: 2,
                marginRight: 4,
              }}
            >
              <TextWidget
                text={`☀ ${abbreviateCourse(day.holiday.name, 14)}`}
                maxLines={1}
                truncate="END"
                style={{
                  fontSize: 9,
                  fontWeight: "700",
                  color: "#B45309",
                }}
              />
            </FlexWidget>
          ) : null}

          {shownDeadlines.map((dl) => {
            const urgent = dl.derived_status === "missing";
            return (
              <FlexWidget
                key={`dl-${dl.id}`}
                style={{
                  backgroundColor: urgent ? "#FEF2F2" : "#FFFBEB",
                  borderRadius: 5,
                  borderLeftWidth: 2,
                  borderLeftColor: urgent ? "#B91C1C" : "#B45309",
                  paddingHorizontal: 5,
                  paddingVertical: 2,
                  marginRight: 4,
                }}
              >
                <TextWidget
                  text={abbreviateCourse(dl.title, 13)}
                  maxLines={1}
                  truncate="END"
                  style={{
                    fontSize: 9,
                    fontWeight: "700",
                    color: urgent ? "#B91C1C" : "#92400E",
                  }}
                />
              </FlexWidget>
            );
          })}

          {shownClasses.map((cls) => (
            <FlexWidget
              key={cls.session_key}
              style={{
                backgroundColor: isToday ? "#FFFFFF" : "#F7F8F5",
                borderRadius: 5,
                borderLeftWidth: 2,
                borderLeftColor: courseHex(cls.course_color_index),
                paddingHorizontal: 5,
                paddingVertical: 2,
                marginRight: 4,
              }}
            >
              <TextWidget
                text={`${formatCompactClock(cls.start_time)} ${abbreviateCourse(
                  cls.course_name,
                  8
                )}`}
                maxLines={1}
                truncate="END"
                style={{
                  fontSize: 9,
                  fontWeight: "600",
                  color: "#14211D",
                }}
              />
            </FlexWidget>
          ))}

          {overflowCount > 0 ? (
            <TextWidget
              text={`+${overflowCount}`}
              style={{
                fontSize: 9,
                fontWeight: "700",
                color: "#52625D",
                backgroundColor: "#EEF1EC",
                paddingHorizontal: 5,
                paddingVertical: 2,
                borderRadius: 5,
              }}
            />
          ) : null}

          {!day.holiday && shownClasses.length === 0 && shownDeadlines.length === 0 ? (
            <TextWidget
              text="No classes scheduled"
              style={{
                fontSize: 9,
                color: "#74847F",
              }}
            />
          ) : null}
        </FlexWidget>
      </FlexWidget>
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
        <ListWidget
          style={{
            width: "match_parent",
            height: "match_parent",
          }}
        >
          {days.map((day) => (
            <DayRow key={day.date} day={day} />
          ))}
        </ListWidget>
      )}
    </FlexWidget>
  );
}
