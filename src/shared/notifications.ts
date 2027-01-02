export const notificationDefaults = {
  dueToday: true, overdue: true, lowSupplies: true,
  expenses: false, bills: false, payments: false, changes: false,
  handovers: false, completions: false, supplies: false, notes: false,
};

export type NotificationPreferences = typeof notificationDefaults;
export type Activity = Exclude<keyof NotificationPreferences, "dueToday" | "overdue" | "lowSupplies">;
export type Alert = { id: number; kind: Activity; message: string };
