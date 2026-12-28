import { ExternalLink, FileText, Link2, PlaySquare, ClipboardList } from "lucide-react";
import type { Attachment } from "../api/client";

function AttachmentIcon({ type }: { type: string }) {
  switch (type) {
    case "drive_file":
      return <FileText className="h-4 w-4 text-[#0F6B54]" />;
    case "youtube":
      return <PlaySquare className="h-4 w-4 text-[#B91C1C]" />;
    case "form":
      return <ClipboardList className="h-4 w-4 text-[#6E3E7B]" />;
    default:
      return <Link2 className="h-4 w-4 text-[#255B84]" />;
  }
}

function typeLabel(type: string): string {
  switch (type) {
    case "drive_file":
      return "Drive file";
    case "youtube":
      return "Video";
    case "form":
      return "Form";
    default:
      return "Link";
  }
}

export function AttachmentList({ attachments }: { attachments: Attachment[] }) {
  if (!attachments.length) return null;

  return (
    <div className="mt-3 border-t border-[#D9E0DB] pt-3">
      <div className="mb-2 text-xs font-medium text-[#52625D]">Attachments</div>
      <ul className="divide-y divide-[#D9E0DB] border border-[#D9E0DB] bg-[#F7F8F5]">
        {attachments.map((att, index) => (
          <li key={`${att.url}-${index}`}>
            <a
              href={att.url || "#"}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-[#14211D] transition-colors hover:bg-[#EEF1EC]"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <AttachmentIcon type={att.type} />
                <span className="truncate font-medium">{att.title}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-[#52625D]">
                <span>{typeLabel(att.type)}</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
