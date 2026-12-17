import { registerPlugin } from "@capacitor/core";
import { isAndroidNativeCallRuntime } from "./callScenarios";
import {
  ImportSleepLogsResult,
  SleepStore,
  parseAutomateSleepPayload,
  parseSleepAsAndroidCsv,
} from "./sleepTracking";

export interface HealthConnectAvailability {
  available: boolean;
  sdkSupported: boolean;
  providerInstalled: boolean;
  status: "framework_available" | "app_installed" | "not_installed" | "web_runtime";
}

interface SleepBridgeNativePlugin {
  consumePendingSleepImport: () => Promise<{ payloadsJson?: string }>;
  checkHealthConnectAvailability: () => Promise<Partial<HealthConnectAvailability>>;
  addListener?: (
    eventName: "nativeSleepImport",
    listenerFunc: (payload: { count?: number }) => void
  ) => Promise<{ remove: () => Promise<void> }>;
}

const SleepBridge = registerPlugin<SleepBridgeNativePlugin>("SleepBridge");

export async function checkNativeHealthConnectAvailability(): Promise<HealthConnectAvailability> {
  if (!isAndroidNativeCallRuntime()) {
    return {
      available: false,
      sdkSupported: false,
      providerInstalled: false,
      status: "web_runtime",
    };
  }
  try {
    const res = await SleepBridge.checkHealthConnectAvailability();
    return {
      available: Boolean(res?.available),
      sdkSupported: Boolean(res?.sdkSupported),
      providerInstalled: Boolean(res?.providerInstalled),
      status:
        res?.status === "framework_available" ||
        res?.status === "app_installed" ||
        res?.status === "not_installed"
          ? res.status
          : "not_installed",
    };
  } catch {
    return {
      available: false,
      sdkSupported: false,
      providerInstalled: false,
      status: "not_installed",
    };
  }
}

export async function drainPendingNativeSleepImports(): Promise<ImportSleepLogsResult | null> {
  if (!isAndroidNativeCallRuntime()) return null;
  try {
    const res = await SleepBridge.consumePendingSleepImport();
    const rawJson = typeof res?.payloadsJson === "string" ? res.payloadsJson : "[]";
    const payloads = JSON.parse(rawJson);
    if (!Array.isArray(payloads) || payloads.length === 0) return null;

    const collectedLogs = [];
    for (const entry of payloads) {
      if (typeof entry !== "string" || !entry.trim()) continue;
      const trimmed = entry.trim();
      const autoRes = parseAutomateSleepPayload(trimmed);
      if (autoRes.logs.length > 0) {
        collectedLogs.push(...autoRes.logs);
        continue;
      }
      const csvRes = parseSleepAsAndroidCsv(trimmed);
      if (csvRes.logs.length > 0) {
        collectedLogs.push(...csvRes.logs);
      }
    }

    if (collectedLogs.length === 0) return null;
    return SleepStore.importLogs(collectedLogs);
  } catch {
    return null;
  }
}

export async function addNativeSleepImportListener(
  onImported: () => void
): Promise<() => void> {
  if (!isAndroidNativeCallRuntime() || typeof SleepBridge.addListener !== "function") {
    return () => {};
  }
  try {
    const handle = await SleepBridge.addListener("nativeSleepImport", () => {
      onImported();
    });
    return () => {
      void handle.remove();
    };
  } catch {
    return () => {};
  }
}
