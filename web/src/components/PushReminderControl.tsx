import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import Icon from "./Icon";
import {
  disablePushSubscription,
  registerPushSubscription,
  resolveStartupReminderStatus,
  type SubscriptionCredentials,
} from "../lib/hourly-reminders";

type ReminderState =
  | "loading"
  | "unsupported"
  | "setup-required"
  | "denied"
  | "enabled"
  | "disabled"
  | "error";

export default function PushReminderControl() {
  const [state, setState] = useState<ReminderState>("loading");
  const [message, setMessage] = useState("Checking reminder status...");
  const [busy, setBusy] = useState(false);
  const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim();

  useEffect(() => {
    let cancelled = false;

    async function detectState() {
      try {
        const pushSupported =
          "serviceWorker" in navigator
          && "PushManager" in window
          && "Notification" in window;
        const notificationPermission = pushSupported
          ? Notification.permission
          : "unsupported";

        let subscription: PushSubscription | null = null;
        if (
          "serviceWorker" in navigator
          && "PushManager" in window
        ) {
          try {
            const scope = import.meta.env.BASE_URL;
            const registration = await navigator.serviceWorker.getRegistration(scope);
            subscription = registration
              ? await registration.pushManager.getSubscription()
              : null;
          } catch {
            subscription = null;
          }
        }

        let serverEnabled: boolean | null = null;
        const { data, error } = await supabase.functions.invoke<{
          enabled?: boolean
        }>("manage-push-subscription", {
          body: { action: "status" },
        });
        if (cancelled) return;

        if (!error && typeof data?.enabled === "boolean") {
          serverEnabled = data.enabled;
        }

        if (error || serverEnabled === null) {
          setState("error");
          setMessage("Could not verify hourly reminder status.");
          return;
        }

        const reminderStatus = resolveStartupReminderStatus(
          Boolean(subscription),
          notificationPermission,
          serverEnabled,
        );

        if (reminderStatus === "enabled") {
          setState("enabled");
          if (!subscription) {
            setMessage("Server reminders are active, but no browser subscription is available.");
          } else if (notificationPermission === "denied") {
            setMessage("Server reminders are active, but notification permission is blocked.");
          } else if (notificationPermission === "granted") {
            setMessage("Hourly reminders enabled.");
          } else {
            setMessage("Server reminders are active, but this browser cannot receive notifications.");
          }
        } else if (!pushSupported) {
          setState("unsupported");
          setMessage("Push reminders are not supported in this browser.");
        } else if (!vapidPublicKey && !subscription) {
          setState("setup-required");
          setMessage("Setup required: VITE_VAPID_PUBLIC_KEY is not configured.");
        } else {
          setState("disabled");
          setMessage("Hourly reminders disabled.");
        }
      } catch {
        if (!cancelled) {
          setState("error");
          setMessage("Could not check hourly reminder status.");
        }
      }
    }

    void detectState();
    return () => {
      cancelled = true;
    };
  }, [vapidPublicKey]);

  async function enableReminder() {
    if (busy) return;
    setBusy(true);
    setState("loading");
    setMessage("Enabling hourly reminders...");

    try {
      if (
        !("serviceWorker" in navigator)
        || !("PushManager" in window)
        || !("Notification" in window)
      ) {
        setState("unsupported");
        setMessage("Push reminders are not supported in this browser.");
        return;
      }

      if (!vapidPublicKey) {
        setState("setup-required");
        setMessage("Setup required: VITE_VAPID_PUBLIC_KEY is not configured.");
        return;
      }

      const permission = Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
      if (permission !== "granted") {
        setState("denied");
        setMessage(
          permission === "denied"
            ? "Notifications are blocked. Allow them in browser settings."
            : "Notification permission was not granted.",
        );
        return;
      }

      const scope = import.meta.env.BASE_URL;
      const registration = await navigator.serviceWorker.register(
        `${scope}push-sw.js`,
        { scope },
      );

      await registerPushSubscription({
        registration,
        vapidPublicKey,
        invokeRegister: async (credentials: SubscriptionCredentials) => {
          const { error } = await supabase.functions.invoke(
            "manage-push-subscription",
            {
              body: {
                action: "register",
                endpoint: credentials.endpoint,
                p256dh_key: credentials.p256dh_key,
                auth_key: credentials.auth_key,
              },
            },
          );
          return { error };
        },
      });

      setState("enabled");
      setMessage("Hourly reminders enabled.");
    } catch (error) {
      setState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not enable hourly reminders.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function disableReminder() {
    if (busy) return;
    setBusy(true);

    try {
      let subscription: PushSubscription | null = null;
      if ("serviceWorker" in navigator && "PushManager" in window) {
        try {
          const scope = import.meta.env.BASE_URL;
          const registration = await navigator.serviceWorker.getRegistration(scope);
          subscription = registration
            ? await registration.pushManager.getSubscription()
            : null;
        } catch {
          subscription = null;
        }
      }

      await disablePushSubscription({
        subscription,
        invokeDisable: async () => {
          const { error } = await supabase.functions.invoke(
            "manage-push-subscription",
            { body: { action: "disable" } },
          );
          return { error };
        },
      });

      setState("disabled");
      setMessage("Hourly reminders disabled.");
    } catch (error) {
      setState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not disable hourly reminders.",
      );
    } finally {
      setBusy(false);
    }
  }

  const enabled = state === "enabled";

  return (
    <div className="push-reminder-control" role="group" aria-label="Hourly reminder settings">
      <button
        type="button"
        role="menuitem"
        className="profile-menu-action"
        disabled={busy || state === "unsupported" || state === "setup-required"}
        onClick={enabled ? () => void disableReminder() : () => void enableReminder()}
      >
        <span className="profile-action-icon profile-action-icon-blue">
          <Icon name="bell" size={17} />
        </span>
        <span>
          {busy
            ? "Updating hourly reminders..."
            : enabled
              ? "Disable Hourly Reminders"
              : "Enable Hourly Reminders"}
          <small>{message}</small>
        </span>
      </button>
    </div>
  );
}
