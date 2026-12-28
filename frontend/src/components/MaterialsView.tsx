import { ExternalLink, Search } from "lucide-react";
import { useMemo, useState } from "react";
import type { Course, CourseMaterial } from "../api/client";
import { formatRelativeTime, getCourseColor } from "../utils/time";
import { AttachmentList } from "./AttachmentList";

interface MaterialsViewProps {
  materials: CourseMaterial[];
  courses: Course[];
  selectedCourseId: number | null;
  onSelectCourse: (courseId: number | null) => void;
  nowMs: number;
  loading: boolean;
}

export function MaterialsView({
  materials,
  courses,
  selectedCourseId,
  onSelectCourse,
  nowMs,
  loading,
}: MaterialsViewProps) {
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return materials.filter((item) => {
      if (selectedCourseId !== null && item.course_id !== selectedCourseId) return false;
      if (q) {
        const hay = `${item.title} ${item.description || ""} ${item.course_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [materials, selectedCourseId, search]);

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="font-display text-3xl font-medium tracking-tight text-[#14211D]">
          Course materials
        </h1>
        <span className="tabular-nums text-xs text-[#52625D]">
          {filtered.length} item{filtered.length === 1 ? "" : "s"}
        </span>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-b border-[#D9E0DB] pb-4">
        <select
          aria-label="Filter materials by course"
          value={selectedCourseId ?? ""}
          onChange={(e) =>
            onSelectCourse(e.target.value ? Number(e.target.value) : null)
          }
          className="border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
        >
          <option value="">All courses</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#52625D]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search materials"
            className="w-56 border border-[#D9E0DB] bg-white py-1.5 pr-3 pl-8 text-xs text-[#14211D] placeholder:text-[#52625D]"
          />
        </div>
      </div>

      {loading ? (
        <div className="mt-8 border border-[#D9E0DB] bg-white p-8 text-center text-sm text-[#52625D]">
          Loading materials…
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-8 border border-[#D9E0DB] bg-white p-8 text-center">
          <p className="text-sm font-medium text-[#14211D]">No course materials found</p>
          <p className="mt-1 text-xs text-[#52625D]">
            Lecture slides, reading PDFs, and reference links posted in Classroom appear here.
          </p>
        </div>
      ) : (
        <div className="mt-5 divide-y divide-[#D9E0DB] border border-[#D9E0DB] bg-white">
          {filtered.map((item) => (
            <article key={item.id} className="px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[#52625D]">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: getCourseColor(item.course_color_index) }}
                  />
                  <span>{item.course_name}</span>
                  {item.alternate_link?.includes("mail.google.com") ? (
                    <span className="border border-[#D9E0DB] bg-[#F7F8F5] px-1.5 py-0.5 text-[11px] font-medium text-[#52625D]">
                      Gmail
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-3 text-xs text-[#52625D]">
                  <span className="tabular-nums">
                    {formatRelativeTime(item.posted_at, nowMs)}
                  </span>
                  {item.alternate_link ? (
                    <a
                      href={item.alternate_link}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-[#0F6B54] hover:underline"
                    >
                      <span>
                        {item.alternate_link.includes("mail.google.com")
                          ? "Open in Gmail"
                          : "Open"}
                      </span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : null}
                </div>
              </div>
              <h2 className="mt-2 text-base font-semibold text-[#14211D]">{item.title}</h2>
              {item.description ? (
                <p className="mt-1 whitespace-pre-wrap text-sm text-[#52625D]">
                  {item.description}
                </p>
              ) : null}
              <AttachmentList attachments={item.attachments} />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
