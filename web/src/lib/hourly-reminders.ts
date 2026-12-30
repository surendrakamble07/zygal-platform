export interface SubscriptionCredentials {
  endpoint: string
  p256dh_key: string
  auth_key: string
}

export interface PushInvokeResult {
  error: unknown | null
}

export type ReminderStatus =
  | "enabled"
  | "disabled"
  | "unknown"

export function resolveReminderStatus(
  browserSubscriptionExists: boolean,
  serverEnabled: boolean | null,
): ReminderStatus {
  if (!browserSubscriptionExists) return "disabled"
  if (serverEnabled === null) return "unknown"
  return serverEnabled ? "enabled" : "disabled"
}

export type StartupReminderStatus =
  | "enabled"
  | "disabled"
  | "unknown"

export function resolveStartupReminderStatus(
  browserSubscriptionExists: boolean,
  notificationPermission: NotificationPermission | "unsupported",
  serverEnabled: boolean | null,
): StartupReminderStatus {
  if (serverEnabled === null) return "unknown"
  if (serverEnabled) return "enabled"
  if (!browserSubscriptionExists) return "disabled"
  if (notificationPermission === "denied") return "disabled"
  return "disabled"
}

export function urlBase64ToUint8Array(base64UrlString: string): Uint8Array {
  const padding = "=".repeat((4 - (base64UrlString.length % 4)) % 4)
  const base64 = (base64UrlString + padding).replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(base64)
  return Uint8Array.from(raw, (character) => character.charCodeAt(0))
}

export function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function getSubscriptionCredentials(
  subscription: PushSubscription,
): SubscriptionCredentials {
  const p256dh = subscription.getKey("p256dh")
  const auth = subscription.getKey("auth")
  if (!p256dh || !auth) {
    throw new Error("This push subscription is missing required keys.")
  }

  return {
    endpoint: subscription.endpoint,
    p256dh_key: arrayBufferToBase64Url(p256dh),
    auth_key: arrayBufferToBase64Url(auth),
  }
}

export async function registerPushSubscription({
  registration,
  vapidPublicKey,
  invokeRegister,
}: {
  registration: ServiceWorkerRegistration
  vapidPublicKey: string
  invokeRegister: (payload: SubscriptionCredentials) => Promise<PushInvokeResult>
}): Promise<PushSubscription> {
  const existing = await registration.pushManager.getSubscription()
  const subscription = existing ?? await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey).buffer as BufferSource,
  })

  try {
    const credentials = getSubscriptionCredentials(subscription)
    const result = await invokeRegister(credentials)
    if (result.error) throw new Error("Server registration failed.")
  } catch (error) {
    if (!existing) await subscription.unsubscribe()
    throw error
  }

  return subscription
}

export async function disablePushSubscription({
  subscription,
  invokeDisable,
}: {
  subscription: PushSubscription | null
  invokeDisable: () => Promise<PushInvokeResult>
}): Promise<void> {
  const result = await invokeDisable()
  if (result.error) throw new Error("Server disable failed.")
  if (subscription) {
    const unsubscribed = await subscription.unsubscribe()
    if (!unsubscribed) throw new Error("The browser subscription could not be removed.")
  }
}
