import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";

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
  subscribedOnDevice: boolean;
  serverSubscriptionCount: number;
  busy: boolean;
  error: string | null;
  lastResult: string | null;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  sendTest: () => Promise<void>;
}

export function usePushNotifications(enabled: boolean): PushState {
  const supported =
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;

  const [configured, setConfigured] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    supported ? Notification.permission : "unsupported"
  );
  const [subscribedOnDevice, setSubscribedOnDevice] = useState(false);
  const [serverSubscriptionCount, setServerSubscriptionCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const refreshState = useCallback(async () => {
    if (!enabled) return;
    try {
      const [status, keyInfo] = await Promise.all([
        api.getPushStatus(),
        api.getVapidPublicKey(),
      ]);
      setConfigured(status.configured && Boolean(keyInfo.publicKey));
      setServerSubscriptionCount(status.subscription_count);

      if (supported) {
        setPermission(Notification.permission);
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        if (reg) {
          const sub = await reg.pushManager.getSubscription();
          setSubscribedOnDevice(Boolean(sub));
        } else {
          setSubscribedOnDevice(false);
        }
      }
    } catch {
      // Ignore silent background status errors
    }
  }, [enabled, supported]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const enable = useCallback(async () => {
    if (!supported) {
      setError("This browser does not support Web Push notifications.");
      return;
    }
    setBusy(true);
    setError(null);
    setLastResult(null);

    try {
      const keyData = await api.getVapidPublicKey();
      if (!keyData.configured || !keyData.publicKey) {
        setError("Server VAPID keys are not configured.");
        return;
      }

      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        setError(
          "Notification permission was denied. Allow notifications in your browser site settings and try again."
        );
        return;
      }

      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
        });
      }

      const res = await api.subscribePush(sub.toJSON());
      setSubscribedOnDevice(true);
      setServerSubscriptionCount(res.subscription_count);
      setLastResult("Browser alerts enabled on this device.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to enable browser alerts.");
    } finally {
      setBusy(false);
    }
  }, [supported]);

  const disable = useCallback(async () => {
    setBusy(true);
    setError(null);
    setLastResult(null);

    try {
      let endpoint: string | undefined;
      if (supported) {
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe();
        }
      }
      const res = await api.unsubscribePush(endpoint);
      setSubscribedOnDevice(false);
      setServerSubscriptionCount(res.subscription_count);
      setLastResult("Browser alerts paused for this device.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to pause browser alerts.");
    } finally {
      setBusy(false);
    }
  }, [supported]);

  const sendTest = useCallback(async () => {
    setBusy(true);
    setError(null);
    setLastResult(null);

    try {
      const res = await api.sendTestPush();
      if (res.delivered > 0) {
        setLastResult(`Sent test alert to ${res.delivered} device${res.delivered === 1 ? "" : "s"}.`);
      } else {
        setError("No active browser subscription received the test alert. Try enabling alerts first.");
      }
      await refreshState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send test alert.");
    } finally {
      setBusy(false);
    }
  }, [refreshState]);

  return {
    supported,
    configured,
    permission,
    subscribedOnDevice,
    serverSubscriptionCount,
    busy,
    error,
    lastResult,
    enable,
    disable,
    sendTest,
  };
}
