import { registerPlugin } from "@capacitor/core";
import {
  ActiveCallStepStatus,
  NativeTriggeredCallPayload,
  isAndroidNativeCallRuntime,
} from "./callScenarios";
import { CallRingtoneMode } from "./appSettings";
import { CallStepType } from "./store";

export interface NativeCallStepSnapshot {
  id: string;
  stepIndex: number;
  text: string;
  stepType: CallStepType;
  durationMinutes: number;
  skipped: boolean;
  hasStepAudio?: boolean;
}

export type NativeCallOverlayActionType =
  | "answer"
  | "snooze"
  | "enter_dismiss_reason"
  | "cancel_dismiss_reason"
  | "submit_dismiss_reason"
  | "start_timer"
  | "extend_timer"
  | "timer_finished"
  | "complete_step"
  | "enter_guided_views"
  | "whitelist_app_opened";

export interface NativeCallOverlayAction {
  id?: string;
  type: NativeCallOverlayActionType;
  callId?: string;
  stepIndex?: number;
  dateStr?: string;
  snoozeMinutes?: number;
  snoozedUntil?: number;
  snoozeCount?: number;
  reason?: string;
  packageName?: string;
  appLabel?: string;
  timerTargetSec?: number;
  timerStartedAt?: number;
  timerElapsedRealtimeAtStart?: number;
  timestamp?: number;
}

export interface LaunchableAppInfo {
  packageName: string;
  label: string;
}

export interface NativeCallAlarmPayload {
  alarmKey: string;
  requestCode: number;
  triggerAtMs: number;
  callId: string;
  title: string;
  body: string;
  firedKey: string;
  dateStr: string;
  isSnooze: boolean;
  currentStepIndex: number;
  totalSteps: number;
  skippedStepIds: string[];
  stepText: string;
  stepType: CallStepType;
  durationMinutes: number;
  allowSnooze: boolean;
  snoozeMinutes: number;
  snoozeCountToday?: number;
  maxDailyDismissals?: number;
  hasNextStep: boolean;
  stepsJson?: string;
  hasStepAudio?: boolean;
  whitelistedAppsJson?: string;
  ringtoneMode: CallRingtoneMode;
  ringtoneLocalPath: string;
}

export interface NativeCallLockMetadata {
  callId?: string;
  stepStatus?: ActiveCallStepStatus;
  currentStepIndex?: number;
  totalSteps?: number;
  stepText?: string;
  stepType?: CallStepType;
  durationMinutes?: number;
  timerTargetSec?: number;
  timerStartedAt?: number;
  timerElapsedRealtimeAtStart?: number;
  timerBaselineElapsedSec?: number;
  timerElapsedSec?: number;
  timerRemainingSec?: number;
  allowSnooze?: boolean;
  snoozeMinutes?: number;
  snoozeCountToday?: number;
  maxDailyDismissals?: number;
  hasNextStep?: boolean;
  dateStr?: string;
  isPreview?: boolean;
  stepsJson?: string;
  hasStepAudio?: boolean;
  whitelistedAppsJson?: string;
  ringtoneMode?: CallRingtoneMode;
  ringtoneLocalPath?: string;
}

interface StayFocusedNativePlugin {
  getElapsedRealtimeMs: () => Promise<{ elapsedMs?: number }>;
  canDrawOverlays: () => Promise<{ granted?: boolean }>;
  openOverlaySettings: () => Promise<{ opened?: boolean }>;
  openAppDetailsSettings: () => Promise<{ opened?: boolean }>;
  bringAppToFront: () => Promise<{ launched?: boolean; reason?: string }>;
  syncWhitelistedApps: (options: {
    whitelistedAppsJson: string;
  }) => Promise<{ synced?: boolean }>;
  listLaunchableApps: () => Promise<{ apps?: LaunchableAppInfo[] }>;
  launchWhitelistedApp: (options: {
    packageName: string;
  }) => Promise<{ launched?: boolean; reason?: string }>;
  scheduleNativeCallAlarms: (options: {
    alarmsJson: string;
  }) => Promise<{ scheduled?: boolean; count?: number }>;
  consumePendingNativeTrigger: () => Promise<{ triggerJson?: string }>;
  consumePendingCallActions: () => Promise<{ actionsJson?: string }>;
  syncCallUiState: (
    options: {
      title?: string;
      body?: string;
    } & NativeCallLockMetadata
  ) => Promise<{ synced?: boolean; skippedReason?: string }>;
  addListener?: (
    eventName: "nativeCallTriggered" | "callOverlayAction",
    listenerFunc: (data?: any) => void
  ) => Promise<{ remove: () => Promise<void> }>;
  startLock: (
    options: {
      title?: string;
      body?: string;
    } & NativeCallLockMetadata
  ) => Promise<{ started?: boolean; reason?: string }>;
  stopLock: () => Promise<{ stopped?: boolean }>;
  startCallForegroundService: (
    options: {
      title?: string;
      body?: string;
    } & NativeCallLockMetadata
  ) => Promise<{ started?: boolean; reason?: string }>;
  stopCallForegroundService: () => Promise<{ stopped?: boolean }>;
}

const StayFocusedNative = registerPlugin<StayFocusedNativePlugin>("StayFocused");

export async function getNativeElapsedRealtimeMs(): Promise<number | null> {
  if (!isAndroidNativeCallRuntime()) return null;
  try {
    const res = await StayFocusedNative.getElapsedRealtimeMs();
    if (typeof res?.elapsedMs === "number" && Number.isFinite(res.elapsedMs) && res.elapsedMs > 0) {
      return res.elapsedMs;
    }
    return null;
  } catch {
    return null;
  }
}

export async function canDrawOverlaysNative(): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.canDrawOverlays();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function openOverlaySettingsNative(): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.openOverlaySettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openAppDetailsSettingsNative(): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.openAppDetailsSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function bringAppToFrontNative(): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.bringAppToFront();
    return Boolean(res?.launched);
  } catch {
    return false;
  }
}

export async function syncWhitelistedAppsNative(
  apps: ReadonlyArray<LaunchableAppInfo>
): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.syncWhitelistedApps({
      whitelistedAppsJson: JSON.stringify(apps),
    });
    return Boolean(res?.synced);
  } catch {
    return false;
  }
}

export async function listLaunchableAppsNative(): Promise<LaunchableAppInfo[]> {
  if (!isAndroidNativeCallRuntime()) return [];
  try {
    const res = await StayFocusedNative.listLaunchableApps();
    if (!Array.isArray(res?.apps)) return [];
    const seen = new Set<string>();
    const list: LaunchableAppInfo[] = [];
    for (const item of res.apps) {
      if (!item || typeof item !== "object") continue;
      const packageName = typeof item.packageName === "string" ? item.packageName.trim() : "";
      if (!packageName || seen.has(packageName)) continue;
      seen.add(packageName);
      const label =
        typeof item.label === "string" && item.label.trim() ? item.label.trim() : packageName;
      list.push({ packageName, label });
    }
    return list;
  } catch {
    return [];
  }
}

export async function launchWhitelistedAppNative(packageName: string): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  const trimmed = packageName.trim();
  if (!trimmed) return false;
  try {
    const res = await StayFocusedNative.launchWhitelistedApp({ packageName: trimmed });
    return Boolean(res?.launched);
  } catch {
    return false;
  }
}

export async function scheduleNativeCallAlarms(
  alarms: NativeCallAlarmPayload[]
): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.scheduleNativeCallAlarms({
      alarmsJson: JSON.stringify(alarms),
    });
    return Boolean(res?.scheduled);
  } catch {
    return false;
  }
}

export async function consumePendingNativeTrigger(): Promise<NativeTriggeredCallPayload | null> {
  if (!isAndroidNativeCallRuntime()) return null;
  try {
    const res = await StayFocusedNative.consumePendingNativeTrigger();
    const raw = typeof res?.triggerJson === "string" ? res.triggerJson.trim() : "";
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.callId !== "string") {
      return null;
    }
    return parsed as NativeTriggeredCallPayload;
  } catch {
    return null;
  }
}

export async function consumePendingCallActionsNative(): Promise<NativeCallOverlayAction[]> {
  if (!isAndroidNativeCallRuntime()) return [];
  try {
    const res = await StayFocusedNative.consumePendingCallActions();
    const raw = typeof res?.actionsJson === "string" ? res.actionsJson.trim() : "";
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is NativeCallOverlayAction =>
        Boolean(item && typeof item === "object" && typeof item.type === "string")
    );
  } catch {
    return [];
  }
}

export async function syncCallUiStateNative(
  title: string,
  body: string,
  metadata?: NativeCallLockMetadata
): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  try {
    const res = await StayFocusedNative.syncCallUiState({
      title,
      body,
      ...(metadata || {}),
    });
    return Boolean(res?.synced);
  } catch {
    return false;
  }
}

export async function addNativeCallTriggerListener(
  callback: () => void
): Promise<() => void> {
  if (!isAndroidNativeCallRuntime() || typeof StayFocusedNative.addListener !== "function") {
    return () => {};
  }
  try {
    const handle = await StayFocusedNative.addListener("nativeCallTriggered", callback);
    return () => {
      handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

export async function addCallOverlayActionListener(
  callback: (action: NativeCallOverlayAction) => void
): Promise<() => void> {
  if (!isAndroidNativeCallRuntime() || typeof StayFocusedNative.addListener !== "function") {
    return () => {};
  }
  try {
    const handle = await StayFocusedNative.addListener("callOverlayAction", (data) => {
      if (data && typeof data === "object" && typeof data.type === "string") {
        callback(data as NativeCallOverlayAction);
      }
    });
    return () => {
      handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

export async function startStayFocusedServiceNative(
  title: string,
  body: string,
  metadata?: NativeCallLockMetadata
): Promise<boolean> {
  if (!isAndroidNativeCallRuntime()) return false;
  const payload = { title, body, ...(metadata || {}) };
  try {
    const res = await StayFocusedNative.startLock(payload);
    return Boolean(res?.started);
  } catch {
    try {
      const fallback = await StayFocusedNative.startCallForegroundService(payload);
      return Boolean(fallback?.started);
    } catch {
      return false;
    }
  }
}

export async function stopStayFocusedServiceNative(): Promise<void> {
  if (!isAndroidNativeCallRuntime()) return;
  try {
    await StayFocusedNative.stopLock();
  } catch {
    try {
      await StayFocusedNative.stopCallForegroundService();
    } catch {
      // ignore if unavailable
    }
  }
}

export const startCallGuardLockNative = startStayFocusedServiceNative;
export const stopCallGuardLockNative = stopStayFocusedServiceNative;
