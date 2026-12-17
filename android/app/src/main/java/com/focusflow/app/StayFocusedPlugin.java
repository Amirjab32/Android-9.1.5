package com.focusflow.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "StayFocused")
public class StayFocusedPlugin extends Plugin {

    private static volatile WeakReference<StayFocusedPlugin> activePluginRef = new WeakReference<>(null);

    @Override
    public void load() {
        super.load();
        activePluginRef = new WeakReference<>(this);
    }

    public static void notifyNativeCallTriggered() {
        StayFocusedPlugin plugin = activePluginRef.get();
        if (plugin == null) return;
        try {
            plugin.notifyListeners("nativeCallTriggered", new JSObject());
        } catch (Throwable ignored) {}
    }

    public static void emitAndQueueCallAction(Context context, JSONObject actionObj) {
        if (context == null || actionObj == null) return;
        Context appContext = context.getApplicationContext();
        try {
            if (!actionObj.has("id") || actionObj.optString("id", "").trim().isEmpty()) {
                actionObj.put("id", UUID.randomUUID().toString());
            }
            if (!actionObj.has("timestamp")) {
                actionObj.put("timestamp", System.currentTimeMillis());
            }
        } catch (Throwable ignored) {}

        CallGuardState.appendPendingAction(appContext, actionObj);

        StayFocusedPlugin plugin = activePluginRef.get();
        if (plugin != null) {
            try {
                JSObject jsObj = JSObject.fromJSONObject(actionObj);
                plugin.notifyListeners("callOverlayAction", jsObj);
            } catch (Throwable ignored) {}
        }
    }

    @Override
    protected void handleOnResume() {
        activePluginRef = new WeakReference<>(this);
        CallGuardState.isMainUiResumed = true;
        Activity activity = getActivity();
        if (activity != null) {
            CallGuardState.hasMainWindowFocus = activity.hasWindowFocus();
        }
        CallGuardState.updateMainUiVisibility();
        CallGuardState.clearWhitelistBypass();
        Context context = getContext();
        if (context != null) {
            StayFocusedOverlayManager.hideWhitelistReturnPill(context);
            if (CallGuardState.isMainUiVisible || !CallGuardState.isCallLocked) {
                StayFocusedOverlayManager.hideOverlay(context);
            }
        }
        super.handleOnResume();
    }

    @Override
    protected void handleOnPause() {
        CallGuardState.isMainUiResumed = false;
        CallGuardState.updateMainUiVisibility();
        Context context = getContext();
        Activity activity = getActivity();
        if (context != null && (activity == null || !activity.isChangingConfigurations())) {
            if (CallGuardState.isWhitelistBypassActive()) {
                StayFocusedOverlayManager.hideOverlay(context);
                StayFocusedOverlayManager.showWhitelistReturnPill(context);
            } else if (!CallGuardState.isIncomingCallActivityVisible
                && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs
                && !MainActivity.isDeviceKeyguardLocked(context)) {
                StayFocusedOverlayManager.enforceIfLocked(context);
            }
        }
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        if (activePluginRef.get() == this) {
            activePluginRef = new WeakReference<>(null);
        }
        CallGuardState.isMainUiResumed = false;
        CallGuardState.hasMainWindowFocus = false;
        CallGuardState.updateMainUiVisibility();
        Context context = getContext();
        if (context != null && !CallGuardState.isCallLocked) {
            StayFocusedOverlayManager.hideOverlay(context);
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getElapsedRealtimeMs(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("elapsedMs", SystemClock.elapsedRealtime());
        call.resolve(ret);
    }

    @PluginMethod
    public void canDrawOverlays(PluginCall call) {
        Context context = getContext();
        boolean granted = StayFocusedOverlayManager.canDrawOverlays(context);
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            call.resolve(ret);
            return;
        }

        boolean opened = false;
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                intent = new Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + context.getPackageName())
                );
            } else {
                intent = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + context.getPackageName())
                );
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            opened = true;
        } catch (Throwable err) {
            opened = openAppDetailsSettingsInternal(context);
        }

        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppDetailsSettings(PluginCall call) {
        Context context = getContext();
        boolean opened = openAppDetailsSettingsInternal(context);
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    private static boolean openAppDetailsSettingsInternal(Context context) {
        if (context == null) return false;
        try {
            Intent intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + context.getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @PluginMethod
    public void bringAppToFront(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            resolveLaunch(call, false, "context_null");
            return;
        }

        if (CallGuardState.isMainUiVisible) {
            StayFocusedOverlayManager.hideOverlay(context);
            resolveLaunch(call, true, "already_visible");
            return;
        }

        if (!StayFocusedOverlayManager.canDrawOverlays(context)) {
            resolveLaunch(call, false, "overlay_permission_missing");
            return;
        }

        CallGuardState.guidedViewsTransitionUntilMs = SystemClock.elapsedRealtime() + 3500L;
        StayFocusedOverlayManager.hideOverlay(context);
        boolean launched = StayFocusedOverlayManager.bringMainActivityToFront(context);
        resolveLaunch(call, launched, launched ? null : "launch_failed");
    }

    @PluginMethod
    public void syncWhitelistedApps(PluginCall call) {
        Context context = getContext();
        String raw = call.getString("whitelistedAppsJson", "[]");
        String normalized = CallGuardState.normalizeWhitelistedAppsJson(raw);
        CallGuardState.whitelistedAppsJson = normalized;
        if (context != null) {
            CallGuardState.persist(context);
            IncomingCallActivity.refreshIfActive();
            if (StayFocusedOverlayManager.isOverlayShowing()) {
                StayFocusedOverlayManager.syncState(context);
            }
        }
        JSObject ret = new JSObject();
        ret.put("synced", true);
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void listLaunchableApps(PluginCall call) {
        Context context = getContext();
        JSArray out = new JSArray();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("apps", out);
            call.resolve(ret);
            return;
        }

        try {
            PackageManager pm = context.getPackageManager();
            String selfPkg = context.getPackageName();
            Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
            mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> resolved = pm.queryIntentActivities(mainIntent, 0);
            Set<String> seen = new HashSet<>();
            List<CallGuardState.WhitelistedApp> collected = new ArrayList<>();

            if (resolved != null) {
                for (ResolveInfo info : resolved) {
                    if (info == null || info.activityInfo == null) continue;
                    String pkg = info.activityInfo.packageName;
                    if (pkg == null || pkg.trim().isEmpty()) continue;
                    pkg = pkg.trim();
                    if (pkg.equals(selfPkg)
                        || CallGuardState.FOCUSFLOW_PACKAGE.equals(pkg)
                        || seen.contains(pkg)
                        || !CallGuardState.isValidPackageName(pkg)) {
                        continue;
                    }
                    seen.add(pkg);
                    String label = "";
                    try {
                        CharSequence labelCs = info.loadLabel(pm);
                        if (labelCs != null) {
                            label = labelCs.toString().trim();
                        }
                    } catch (Throwable ignored) {}
                    if (label.isEmpty()) label = pkg;
                    collected.add(new CallGuardState.WhitelistedApp(pkg, label));
                }
            }

            Collections.sort(collected, new Comparator<CallGuardState.WhitelistedApp>() {
                @Override
                public int compare(CallGuardState.WhitelistedApp a, CallGuardState.WhitelistedApp b) {
                    int cmp = a.label.compareToIgnoreCase(b.label);
                    return cmp != 0 ? cmp : a.packageName.compareToIgnoreCase(b.packageName);
                }
            });

            for (CallGuardState.WhitelistedApp item : collected) {
                JSObject obj = new JSObject();
                obj.put("packageName", item.packageName);
                obj.put("label", item.label);
                out.put(obj);
            }
        } catch (Throwable ignored) {}

        JSObject ret = new JSObject();
        ret.put("apps", out);
        call.resolve(ret);
    }

    @PluginMethod
    public void launchWhitelistedApp(PluginCall call) {
        Context context = getContext();
        String packageName = call.getString("packageName", "");
        if (context == null) {
            resolveLaunch(call, false, "context_null");
            return;
        }
        boolean ok = launchWhitelistedAppFromCall(context, packageName);
        resolveLaunch(call, ok, ok ? null : "whitelist_launch_rejected_or_unavailable");
    }

    public static boolean launchWhitelistedAppFromCall(Context context, String packageName) {
        if (context == null) return false;
        Context appContext = context.getApplicationContext();
        CallGuardState.restore(appContext);

        if (!CallGuardState.isCallLocked || CallGuardState.isPreview) {
            return false;
        }

        CallGuardState.WhitelistedApp allowed = CallGuardState.findWhitelistedApp(packageName);
        if (allowed == null) {
            return false;
        }

        PackageManager pm = appContext.getPackageManager();
        if (pm == null) return false;
        Intent launchIntent = pm.getLaunchIntentForPackage(allowed.packageName);
        if (launchIntent == null) {
            return false;
        }

        launchIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
        );

        CallGuardState.whitelistBypassUntilMs =
            SystemClock.elapsedRealtime() + CallGuardState.WHITELIST_BYPASS_DURATION_MS;
        CallGuardState.activeWhitelistPackage = allowed.packageName;
        CallGuardState.activeWhitelistLabel = allowed.label;

        StayFocusedOverlayManager.hideOverlay(appContext);

        try {
            appContext.startActivity(launchIntent);
        } catch (Throwable ignored) {
            CallGuardState.clearWhitelistBypass();
            StayFocusedOverlayManager.hideWhitelistReturnPill(appContext);
            StayFocusedOverlayManager.syncState(appContext);
            return false;
        }

        if ("ringing".equals(CallGuardState.activeStepStatus)) {
            CallRingtoneController.stop(appContext);
        }

        try {
            JSONObject action = new JSONObject();
            action.put("type", "whitelist_app_opened");
            action.put("callId", CallGuardState.activeCallId);
            action.put("stepIndex", CallGuardState.currentStepIndex);
            action.put("dateStr", CallGuardState.dateStr);
            action.put("packageName", allowed.packageName);
            action.put("appLabel", allowed.label);
            emitAndQueueCallAction(appContext, action);
        } catch (Throwable ignored) {}

        CallGuardState.isIncomingCallActivityVisible = false;
        IncomingCallActivity.finishIfActive();
        StayFocusedOverlayManager.showWhitelistReturnPill(appContext);
        return true;
    }

    @PluginMethod
    public void scheduleNativeCallAlarms(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("scheduled", false);
            ret.put("count", 0);
            call.resolve(ret);
            return;
        }

        String alarmsJson = call.getString("alarmsJson", "[]");
        int count = CallAlarmScheduler.replaceAndScheduleAll(context, alarmsJson);
        JSObject ret = new JSObject();
        ret.put("scheduled", true);
        ret.put("count", count);
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingNativeTrigger(PluginCall call) {
        Context context = getContext();
        String triggerJson = context != null
            ? CallGuardState.consumePendingNativeTriggeredCallJson(context)
            : "";
        JSObject ret = new JSObject();
        ret.put("triggerJson", triggerJson != null ? triggerJson : "");
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingCallActions(PluginCall call) {
        Context context = getContext();
        String actionsJson = context != null
            ? CallGuardState.consumePendingActionsJson(context)
            : "";
        JSObject ret = new JSObject();
        ret.put("actionsJson", actionsJson != null ? actionsJson : "");
        call.resolve(ret);
    }

    @PluginMethod
    public void syncCallUiState(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("synced", false);
            call.resolve(ret);
            return;
        }

        String callId = call.getString("callId", "");
        if (!CallGuardState.isCallLocked && hasPendingTerminalActionForCall(callId)) {
            JSObject ret = new JSObject();
            ret.put("synced", false);
            ret.put("skippedReason", "pending_terminal_action");
            call.resolve(ret);
            return;
        }

        boolean wasRinging = "ringing".equals(CallGuardState.activeStepStatus);
        long gen = applyCallStateFromPluginCall(context, call);

        boolean isNowRinging = "ringing".equals(CallGuardState.activeStepStatus);
        if (wasRinging && !isNowRinging) {
            CallRingtoneController.stop(context);
            notifyServiceStopRinging(context);
        } else if (!StayFocusedCallService.isRunning() && CallGuardState.isCallLocked) {
            startForegroundServiceInternal(context, gen);
        }

        IncomingCallActivity.refreshIfActive();

        if (CallGuardState.isMainUiVisible || CallGuardState.isIncomingCallActivityVisible) {
            StayFocusedOverlayManager.hideOverlay(context);
        } else if (CallGuardState.isCallLocked
            && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs) {
            StayFocusedOverlayManager.syncState(context);
        }

        JSObject ret = new JSObject();
        ret.put("synced", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startLock(PluginCall call) {
        startLockInternal(call);
    }

    @PluginMethod
    public void stopLock(PluginCall call) {
        stopLockInternal(call);
    }

    @PluginMethod
    public void startCallForegroundService(PluginCall call) {
        startLockInternal(call);
    }

    @PluginMethod
    public void stopCallForegroundService(PluginCall call) {
        stopLockInternal(call);
    }

    private void startLockInternal(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("reason", "context_null");
            call.resolve(ret);
            return;
        }

        boolean wasRinging = "ringing".equals(CallGuardState.activeStepStatus);
        long gen = applyCallStateFromPluginCall(context, call);

        boolean isNowRinging = "ringing".equals(CallGuardState.activeStepStatus);
        boolean started = true;
        String reason = null;

        if (!StayFocusedCallService.isRunning()) {
            started = false;
            try {
                startForegroundServiceInternal(context, gen);
                started = true;
            } catch (Throwable t) {
                reason = t.getMessage() != null ? t.getMessage() : "service_start_failed";
            }
        } else if (wasRinging && !isNowRinging) {
            CallRingtoneController.stop(context);
            notifyServiceStopRinging(context);
        }

        IncomingCallActivity.refreshIfActive();

        if (CallGuardState.isMainUiVisible || CallGuardState.isIncomingCallActivityVisible) {
            StayFocusedOverlayManager.hideOverlay(context);
        } else if (SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs
            && !MainActivity.isDeviceKeyguardLocked(context)) {
            StayFocusedOverlayManager.enforceIfLocked(context);
        }

        JSObject ret = new JSObject();
        ret.put("started", started);
        if (reason != null) ret.put("reason", reason);
        call.resolve(ret);
    }

    private long applyCallStateFromPluginCall(Context context, PluginCall call) {
        String title = call.getString("title", CallGuardState.DEFAULT_TITLE);
        String body = call.getString("body", CallGuardState.DEFAULT_BODY);
        String callId = call.getString("callId", CallGuardState.activeCallId);
        String stepStatus = call.getString("stepStatus", CallGuardState.activeStepStatus);
        Integer currentStepIndex = call.getInt("currentStepIndex", CallGuardState.currentStepIndex);
        Integer totalSteps = call.getInt("totalSteps", CallGuardState.totalSteps);
        String stepText = call.getString("stepText", CallGuardState.stepText);
        String stepType = call.getString("stepType", CallGuardState.stepType);
        Integer durationMinutes = call.getInt("durationMinutes", CallGuardState.durationMinutes);
        Integer timerTargetSec = call.getInt("timerTargetSec", CallGuardState.timerTargetSec);
        Long timerStartedAt = call.getLong("timerStartedAt", CallGuardState.timerStartedAt);
        Long timerElapsedRtAtStart = call.getLong(
            "timerElapsedRealtimeAtStart",
            CallGuardState.timerElapsedRealtimeAtStart
        );
        Integer timerBaselineElapsedSec = call.getInt(
            "timerBaselineElapsedSec",
            CallGuardState.timerBaselineElapsedSec
        );
        Integer timerElapsedSec = call.getInt("timerElapsedSec", CallGuardState.timerElapsedSec);
        Integer timerRemainingSec = call.getInt("timerRemainingSec", -1);
        Boolean allowSnooze = call.getBoolean("allowSnooze", CallGuardState.allowSnooze);
        Integer snoozeMinutes = call.getInt("snoozeMinutes", CallGuardState.snoozeMinutes);
        Integer snoozeCountToday = call.getInt("snoozeCountToday", CallGuardState.snoozeCountToday);
        Integer maxDailyDismissals = call.getInt("maxDailyDismissals", CallGuardState.maxDailyDismissals);
        Boolean hasNextStep = call.getBoolean("hasNextStep", CallGuardState.hasNextStep);
        String dateStr = call.getString("dateStr", CallGuardState.dateStr);
        Boolean isPreview = call.getBoolean("isPreview", false);
        String stepsJson = call.getString("stepsJson", CallGuardState.stepsJson);
        Boolean hasStepAudio = call.getBoolean("hasStepAudio", false);
        String ringtoneMode = call.getString("ringtoneMode", CallGuardState.ringtoneMode);
        String ringtoneLocalPath = call.getString("ringtoneLocalPath", CallGuardState.ringtoneLocalPath);
        boolean hasWhitelistedAppsField = call.getData() != null && call.getData().has("whitelistedAppsJson");
        String whitelistedAppsJson = hasWhitelistedAppsField
            ? CallGuardState.normalizeWhitelistedAppsJson(call.getString("whitelistedAppsJson", "[]"))
            : CallGuardState.whitelistedAppsJson;

        int resolvedTargetSec = timerTargetSec != null ? Math.max(0, timerTargetSec) : 0;
        long resolvedRtAtStart = timerElapsedRtAtStart != null ? Math.max(0L, timerElapsedRtAtStart) : 0L;
        int resolvedBaselineSec = timerBaselineElapsedSec != null ? Math.max(0, timerBaselineElapsedSec) : 0;
        int resolvedElapsedSec = timerElapsedSec != null ? Math.max(0, timerElapsedSec) : 0;
        String resolvedStatus = stepStatus != null ? stepStatus : "";
        String resolvedCallId = callId != null ? callId : "";

        if ("timer_running".equals(resolvedStatus)
            && resolvedTargetSec > 0
            && resolvedRtAtStart == 0L
            && timerRemainingSec != null
            && timerRemainingSec >= 0) {
            resolvedBaselineSec = Math.max(0, resolvedTargetSec - timerRemainingSec);
            resolvedElapsedSec = Math.max(resolvedElapsedSec, resolvedBaselineSec);
            resolvedRtAtStart = SystemClock.elapsedRealtime();
        }

        if (!resolvedCallId.equals(CallGuardState.activeCallId) || !"dismiss_reason".equals(resolvedStatus)) {
            CallGuardState.draftDismissReason = "";
        }

        long gen = ++CallGuardState.lockGeneration;
        CallGuardState.isCallLocked = true;
        CallGuardState.activeCallId = resolvedCallId;
        CallGuardState.activeTitle = title != null && !title.trim().isEmpty()
            ? title.trim()
            : CallGuardState.DEFAULT_TITLE;
        CallGuardState.activeBody = body != null && !body.trim().isEmpty()
            ? body.trim()
            : CallGuardState.DEFAULT_BODY;
        CallGuardState.activeStepStatus = resolvedStatus;
        CallGuardState.currentStepIndex = currentStepIndex != null ? Math.max(0, currentStepIndex) : 0;
        CallGuardState.totalSteps = totalSteps != null ? Math.max(0, totalSteps) : 0;
        CallGuardState.stepText = stepText != null ? stepText : "";
        CallGuardState.stepType = stepType != null ? stepType : "confirm";
        CallGuardState.durationMinutes = durationMinutes != null ? Math.max(1, durationMinutes) : 5;
        CallGuardState.timerTargetSec = resolvedTargetSec;
        CallGuardState.timerStartedAt = timerStartedAt != null ? Math.max(0L, timerStartedAt) : 0L;
        CallGuardState.timerElapsedRealtimeAtStart = resolvedRtAtStart;
        CallGuardState.timerBaselineElapsedSec = resolvedBaselineSec;
        CallGuardState.timerElapsedSec = resolvedElapsedSec;
        CallGuardState.allowSnooze = Boolean.TRUE.equals(allowSnooze);
        CallGuardState.snoozeMinutes = snoozeMinutes != null ? Math.max(1, snoozeMinutes) : 10;
        CallGuardState.snoozeCountToday = snoozeCountToday != null ? Math.max(0, snoozeCountToday) : 0;
        CallGuardState.maxDailyDismissals = CallGuardState.clampMaxDailyDismissals(
            maxDailyDismissals != null ? maxDailyDismissals : 3
        );
        CallGuardState.hasNextStep = Boolean.TRUE.equals(hasNextStep);
        CallGuardState.dateStr = dateStr != null ? dateStr : "";
        CallGuardState.isPreview = Boolean.TRUE.equals(isPreview);
        CallGuardState.stepsJson = stepsJson != null ? stepsJson : "";
        CallGuardState.hasStepAudio = Boolean.TRUE.equals(hasStepAudio);
        CallGuardState.ringtoneMode = ringtoneMode != null && !ringtoneMode.isEmpty() ? ringtoneMode : "system";
        CallGuardState.ringtoneLocalPath = ringtoneLocalPath != null ? ringtoneLocalPath : "";
        CallGuardState.whitelistedAppsJson = whitelistedAppsJson;

        CallGuardState.persist(context);
        MainActivity.syncWindowFlagsForActiveActivity();
        return gen;
    }

    private static boolean hasPendingTerminalActionForCall(String callId) {
        if (callId == null || callId.trim().isEmpty()) return false;
        String raw = CallGuardState.pendingActionsJson;
        if (raw == null || raw.trim().isEmpty()) return false;
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                if (!callId.equals(item.optString("callId", ""))) continue;
                String type = item.optString("type", "");
                if ("snooze".equals(type)
                    || "complete_step".equals(type)
                    || "submit_dismiss_reason".equals(type)) {
                    return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private static void startForegroundServiceInternal(Context context, long gen) {
        Intent serviceIntent = new Intent(context, StayFocusedCallService.class);
        serviceIntent.setAction(StayFocusedCallService.ACTION_START);
        serviceIntent.putExtra(StayFocusedCallService.EXTRA_LOCK_GEN, gen);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(serviceIntent);
        } else {
            context.startService(serviceIntent);
        }
    }

    private static void notifyServiceStopRinging(Context context) {
        if (!StayFocusedCallService.isRunning()) return;
        try {
            Intent stopRingingIntent = new Intent(context, StayFocusedCallService.class);
            stopRingingIntent.setAction(StayFocusedCallService.ACTION_STOP_RINGING);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(stopRingingIntent);
            } else {
                context.startService(stopRingingIntent);
            }
        } catch (Throwable ignored) {}
    }

    private void stopLockInternal(PluginCall call) {
        Context context = getContext();
        if (context != null) {
            CallRingtoneController.stop(context);
            CallGuardState.clearLock(context);
            IncomingCallActivity.finishIfActive();
            MainActivity.syncWindowFlagsForActiveActivity();
            StayFocusedOverlayManager.hideWhitelistReturnPill(context);
            StayFocusedOverlayManager.hideOverlay(context);
            StayFocusedCallService.cancelAllCallNotifications(context);
            try {
                Intent stopIntent = new Intent(context, StayFocusedCallService.class);
                stopIntent.setAction(StayFocusedCallService.ACTION_STOP);
                if (StayFocusedCallService.isRunning()) {
                    context.startService(stopIntent);
                } else {
                    context.stopService(stopIntent);
                }
            } catch (Throwable ignored) {
                try {
                    context.stopService(new Intent(context, StayFocusedCallService.class));
                } catch (Throwable ignored2) {}
            }
        } else {
            CallGuardState.lockGeneration++;
            CallGuardState.isCallLocked = false;
        }
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    private void resolveLaunch(PluginCall call, boolean launched, String reason) {
        JSObject ret = new JSObject();
        ret.put("launched", launched);
        if (reason != null) ret.put("reason", reason);
        call.resolve(ret);
    }
}
