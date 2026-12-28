import { useEffect } from "react";
import { API_BASE_URL, type AppNotification, type SyncStats } from "../api/client";

interface UseNotificationStreamOptions {
  enabled: boolean;
  onNotification: (notif: AppNotification) => void;
  onSyncCompleted: (stats: SyncStats) => void;
  onSyncError: (message: string) => void;
}

export function useNotificationStream({
  enabled,
  onNotification,
  onSyncCompleted,
  onSyncError,
}: UseNotificationStreamOptions): void {
  useEffect(() => {
    if (!enabled) return;

    const es = new EventSource(`${API_BASE_URL}/api/v1/notifications/stream`, {
      withCredentials: true,
    });

    const handleNotification = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as AppNotification;
        onNotification(parsed);
      } catch {
        // ignore malformed frames
      }
    };

    const handleSyncCompleted = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as SyncStats;
        onSyncCompleted(parsed);
      } catch {
        // ignore malformed frames
      }
    };

    const handleSyncError = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as { error?: string };
        if (parsed.error) onSyncError(parsed.error);
      } catch {
        // ignore malformed frames
      }
    };

    es.addEventListener("notification", handleNotification);
    es.addEventListener("sync_completed", handleSyncCompleted);
    es.addEventListener("sync_error", handleSyncError);

    return () => {
      es.removeEventListener("notification", handleNotification);
      es.removeEventListener("sync_completed", handleSyncCompleted);
      es.removeEventListener("sync_error", handleSyncError);
      es.close();
    };
  }, [enabled, onNotification, onSyncCompleted, onSyncError]);
}
