import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";

const LOCAL_ALERTS_STORAGE_KEY = "classhelper_local_alerts";

export type AlertMode = "off" | "webpush" | "local";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export interface PushState {
  supported: boolean;
  configured: boolean;
  permission: NotificationPermission | "unsupported";
  mode: AlertMode;
  subscribedOnDevice: boolean;
  serverSubscriptionCount: number;
  busy: boolean;
  error: string | null;
  lastResult: string | null;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  sendTest: () => Promise<void>;
  showLocalNotification: (
    title: string,
    body: string,
    url?: string,
    tag?: string
  ) => Promise<boolean>;
}

export function usePushNotifications(enabled: boolean): PushState {
  const hasNotifications =
    typeof window !== "undefined" && "Notification" in window;
  const hasPushManager =
    hasNotifications &&
    "serviceWorker" in navigator &&
    "PushManager" in window;

  const [configured, setConfigured] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    hasNotifications ? Notification.permission : "unsupported"
  );
  const [mode, setMode] = useState<AlertMode>("off");
  const [subscribedOnDevice, setSubscribedOnDevice] = useState(false);
  const [serverSubscriptionCount, setServerSubscriptionCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const showLocalNotification = useCallback(
    async (
      title: string,
      body: string,
      url = "/",
      tag = "classhelper-update"
    ): Promise<boolean> => {
      if (!hasNotifications || Notification.permission !== "granted") {
        return false;
      }

      if ("serviceWorker" in navigator) {
        try {
          const existingReg = await navigator.serviceWorker.getRegistration("/sw.js");
          const reg = existingReg || (await navigator.serviceWorker.register("/sw.js"));
          await reg.showNotification(title, {
            body,
            tag,
            data: { url },
          });
          return true;
        } catch {
          // Fall through to Notification constructor below
        }
      }

      try {
        const note = new Notification(title, { body, tag });
        note.onclick = () => {
          window.focus();
          note.close();
        };
        return true;
      } catch {
        return false;
      }
    },
    [hasNotifications]
  );

  const refreshState = useCallback(async () => {
    if (!enabled) return;
    try {
      const [status, keyInfo] = await Promise.all([
        api.getPushStatus(),
        api.getVapidPublicKey(),
      ]);
      setConfigured(status.configured && Boolean(keyInfo.publicKey));
      let subCount = status.subscription_count;

      if (hasNotifications) {
        setPermission(Notification.permission);
      }

      let activeSub: PushSubscription | null = null;
      if (hasPushManager) {
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        if (reg) {
          activeSub = await reg.pushManager.getSubscription();
        }
      }

      if (activeSub) {
        if (subCount === 0) {
          try {
            const syncRes = await api.subscribePush(activeSub.toJSON());
            subCount = syncRes.subscription_count;
          } catch {
            // Leave existing count as-is if sync fails
          }
        }
        window.localStorage.removeItem(LOCAL_ALERTS_STORAGE_KEY);
        setSubscribedOnDevice(true);
        setMode("webpush");
      } else {
        setSubscribedOnDevice(false);
        const localOptIn =
          hasNotifications &&
          Notification.permission === "granted" &&
          window.localStorage.getItem(LOCAL_ALERTS_STORAGE_KEY) === "1";
        setMode(localOptIn ? "local" : "off");
      }

      setServerSubscriptionCount(subCount);
    } catch {
      // Ignore silent background status errors
    }
  }, [enabled, hasNotifications, hasPushManager]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const enable = useCallback(async () => {
    if (!hasNotifications) {
      setError("This browser does not support desktop or push notifications.");
      return;
    }
    setBusy(true);
    setError(null);
    setLastResult(null);

    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        setMode("off");
        setError(
          "Notification permission was denied. Allow notifications for localhost:5173 in your browser site settings, then try again."
        );
        return;
      }

      const keyData = await api.getVapidPublicKey();
      const canTryPush =
        hasPushManager && keyData.configured && Boolean(keyData.publicKey);

      if (canTryPush) {
        try {
          const reg = await navigator.serviceWorker.register("/sw.js");
          await navigator.serviceWorker.ready;

          const appKey = urlBase64ToUint8Array(keyData.publicKey);
          let sub = await reg.pushManager.getSubscription();
          if (!sub) {
            try {
              sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: appKey,
              });
            } catch (subErr) {
              if (
                subErr instanceof DOMException &&
                subErr.name === "InvalidStateError"
              ) {
                const stale = await reg.pushManager.getSubscription();
                if (stale) {
                  await stale.unsubscribe();
                }
                sub = await reg.pushManager.subscribe({
                  userVisibleOnly: true,
                  applicationServerKey: appKey,
                });
              } else {
                throw subErr;
              }
            }
          }

          const res = await api.subscribePush(sub.toJSON());
          window.localStorage.removeItem(LOCAL_ALERTS_STORAGE_KEY);
          setSubscribedOnDevice(true);
          setMode("webpush");
          setServerSubscriptionCount(res.subscription_count);
          setLastResult("Background browser push alerts enabled on this device.");
          return;
        } catch (pushErr) {
          const reason =
            pushErr instanceof Error ? pushErr.message : String(pushErr);
          window.localStorage.setItem(LOCAL_ALERTS_STORAGE_KEY, "1");
          setSubscribedOnDevice(false);
          setMode("local");
          setLastResult(
            `Desktop alerts enabled while this tab is open. Background Web Push was blocked (${reason}). If you use Brave, turn on "Use Google services for push messaging" in brave://settings/privacy and click Retry background push.`
          );
          return;
        }
      }

      window.localStorage.setItem(LOCAL_ALERTS_STORAGE_KEY, "1");
      setSubscribedOnDevice(false);
      setMode("local");
      setLastResult(
        keyData.configured
          ? "Desktop alerts enabled while ClassHelper is open (Web Push API is unavailable in this browser)."
          : "Desktop alerts enabled while ClassHelper is open (server VAPID keys not set)."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to enable browser alerts.");
    } finally {
      setBusy(false);
    }
  }, [hasNotifications, hasPushManager]);

  const disable = useCallback(async () => {
    setBusy(true);
    setError(null);
    setLastResult(null);

    try {
      let endpoint: string | undefined;
      if (hasPushManager) {
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe();
        }
      }
      if (endpoint || serverSubscriptionCount > 0) {
        const res = await api.unsubscribePush(endpoint);
        setServerSubscriptionCount(res.subscription_count);
      }
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(LOCAL_ALERTS_STORAGE_KEY);
      }
      setSubscribedOnDevice(false);
      setMode("off");
      setLastResult("Browser alerts paused for this device.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to pause browser alerts.");
    } finally {
      setBusy(false);
    }
  }, [hasPushManager, serverSubscriptionCount]);

  const sendTest = useCallback(async () => {
    setBusy(true);
    setError(null);
    setLastResult(null);

    try {
      if (mode === "webpush" || serverSubscriptionCount > 0) {
        const res = await api.sendTestPush();
        if (res.delivered > 0) {
          setLastResult(
            `Sent test push to ${res.delivered} device${res.delivered === 1 ? "" : "s"}. If you don't see a banner, check Windows Notifications and Focus Assist.`
          );
          await refreshState();
          return;
        }

        const localShown = await showLocalNotification(
          "ClassHelper alerts active",
          "Desktop notifications are working while ClassHelper is open.",
          "/",
          "classhelper-test"
        );
        setError(
          res.detail
            ? `${res.detail}${localShown ? " (Sent a direct desktop notification instead.)" : ""}`
            : localShown
              ? "Web Push delivery failed; sent a direct desktop notification instead."
              : "No active browser subscription received the test alert. Try enabling alerts first."
        );
        await refreshState();
        return;
      }

      if (hasNotifications && Notification.permission === "granted") {
        const shown = await showLocalNotification(
          "ClassHelper alerts active",
          "Desktop notifications are working while ClassHelper is open.",
          "/",
          "classhelper-test"
        );
        if (shown) {
          setLastResult(
            "Sent a desktop test notification to this browser. If you don't see a banner, check Windows Notifications and Focus Assist / Do Not Disturb."
          );
        } else {
          setError("Could not trigger a desktop notification in this browser.");
        }
        return;
      }

      setError("Notification permission is not granted yet. Click Enable browser alerts first.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send test alert.");
    } finally {
      setBusy(false);
    }
  }, [hasNotifications, mode, refreshState, serverSubscriptionCount, showLocalNotification]);

  return {
    supported: hasNotifications,
    configured,
    permission,
    mode,
    subscribedOnDevice,
    serverSubscriptionCount,
    busy,
    error,
    lastResult,
    enable,
    disable,
    sendTest,
    showLocalNotification,
  };
}
