import { call } from "./api.ts";

const isApple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** Why this browser can't show reminders, or null if it can. */
export function whyNot(): string | null {
  if (import.meta.env.DEV) return "Reminders on this device only work in a built Hearth, not in development.";
  if (!isSecureContext) return "Reminders on this device need Hearth to be opened at an https:// address.";
  if ("PushManager" in window && "Notification" in window && "serviceWorker" in navigator) return null;
  return isApple
    ? "To get reminders here, add Hearth to your home screen: tap Share, then Add to Home Screen. Open it from there, sign in, and turn them on."
    : "This browser can't show reminders.";
}

const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
const register = (s: PushSubscription) => call("PUT", "/push", s.toJSON());

export async function turnOn() {
  // First, because Safari only allows asking straight after a tap.
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for Hearth. Allow them in this device's settings, then try again.");
  const { key } = await call<{ key: string }>("GET", "/push");
  // Waiting on its own would never end if this failed when the page opened.
  await navigator.serviceWorker.register("/sw.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  // One made for another house's key at this address can't be used.
  await (await pushManager.getSubscription())?.unsubscribe();
  const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => {
    throw new Error("This browser couldn't set up notifications. Some privacy settings turn them off.");
  });
  await register(subscription);
}

export async function turnOff() {
  await (await current())?.unsubscribe();
  await call("DELETE", "/push");
}

/** Whether they're on. Also tells Hearth again, as signing back in starts afresh and browsers can change the address. */
export async function isOn() {
  if (whyNot() || Notification.permission !== "granted") return false;
  const subscription = await current();
  if (subscription) await register(subscription);
  return !!subscription;
}
