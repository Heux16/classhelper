import { Bell, CheckCircle2, AlertCircle, X } from "lucide-react";

export interface ToastItem {
  id: string;
  tone: "info" | "success" | "error";
  title: string;
  body?: string;
}

export function ToastBanner({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (!toasts.length) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-20 z-50 flex w-full max-w-sm flex-col gap-2 md:bottom-5"
    >
      {toasts.map((toast) => {
        const borderTone =
          toast.tone === "error"
            ? "border-l-[#B91C1C]"
            : toast.tone === "success"
              ? "border-l-[#0F6B54]"
              : "border-l-[#255B84]";
        const Icon =
          toast.tone === "error"
            ? AlertCircle
            : toast.tone === "success"
              ? CheckCircle2
              : Bell;
        const iconColor =
          toast.tone === "error"
            ? "text-[#B91C1C]"
            : toast.tone === "success"
              ? "text-[#0F6B54]"
              : "text-[#255B84]";

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-3 border border-[#D9E0DB] border-l-4 ${borderTone} bg-white px-4 py-3 shadow-sm`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-[#14211D]">{toast.title}</p>
              {toast.body ? (
                <p className="mt-0.5 text-xs text-[#52625D]">{toast.body}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss alert"
              className="rounded p-0.5 text-[#52625D] hover:bg-[#EEF1EC] hover:text-[#14211D]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
