import type { MemberRequest } from "./api.ts";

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
type Push = { /** The house's public key. */ key: string; /** Where this sign-in gets its reminders, if they're on. */ endpoint: string | null };
const RETRY = "This device couldn't finish setting up reminders. Check your connection and try again.";

export async function turnOn(request: MemberRequest) {
  // First, because Safari only allows asking straight after a tap.
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for Hearth. Allow them in this device's settings, then try again.");
  const { key } = await request<Push>("GET", "/push");
  await navigator.serviceWorker.register("/sw.js").catch(() => { throw new Error(RETRY); });
  // If installing it fails, "ready" never says so.
  const { pushManager } = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => { setTimeout(() => reject(new Error(RETRY)), 15_000); }),
  ]);
  // One made for another house's key at this address can't be used.
  await (await pushManager.getSubscription())?.unsubscribe();
  const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => {
    throw new Error("This browser couldn't set up notifications. Some privacy settings turn them off.");
  });
  await request("PUT", "/push", subscription.toJSON());
}

export async function turnOff(request: MemberRequest) {
  await request("DELETE", "/push");
  await (await current())?.unsubscribe();
}

/** Whether this sign-in has them on. The browser can still be subscribed from an earlier one, which doesn't count. */
export async function isOn(request: MemberRequest) {
  if (whyNot() || Notification.permission !== "granted") return false;
  const subscription = await current();
  return !!subscription && (await request<Push>("GET", "/push")).endpoint === subscription.endpoint;
}
