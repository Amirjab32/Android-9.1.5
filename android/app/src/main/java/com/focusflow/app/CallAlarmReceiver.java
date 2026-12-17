package com.focusflow.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;
import org.json.JSONArray;
import org.json.JSONObject;

public class CallAlarmReceiver extends BroadcastReceiver {

    private static final long SCREEN_WAKE_LOCK_TIMEOUT_MS = 15_000L;

    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        Context appContext = context.getApplicationContext();

        acquireWakeScreenLock(appContext);
        CallGuardState.restore(appContext);

        String alarmJson = intent.getStringExtra(CallAlarmScheduler.EXTRA_ALARM_JSON);
        if (alarmJson == null || alarmJson.trim().isEmpty()) {
            return;
        }

        JSONObject payload;
        try {
            payload = new JSONObject(alarmJson);
        } catch (Throwable ignored) {
            return;
        }

        String callId = payload.optString("callId", "").trim();
        if (callId.isEmpty()) return;

        String alarmKey = payload.optString("alarmKey", "");
        String title = payload.optString("title", CallGuardState.DEFAULT_TITLE).trim();
        if (title.isEmpty()) title = CallGuardState.DEFAULT_TITLE;
        String body = payload.optString("body", CallGuardState.DEFAULT_BODY).trim();
        if (body.isEmpty()) body = CallGuardState.DEFAULT_BODY;
        String firedKey = payload.optString("firedKey", "");
        String dateStr = payload.optString("dateStr", "");
        boolean isSnooze = payload.optBoolean("isSnooze", false);
        int currentStepIndex = Math.max(0, payload.optInt("currentStepIndex", 0));
        int totalSteps = Math.max(0, payload.optInt("totalSteps", 0));
        String stepText = payload.optString("stepText", "");
        String stepType = payload.optString("stepType", "confirm");
        int durationMinutes = Math.max(1, payload.optInt("durationMinutes", 5));
        boolean allowSnooze = payload.optBoolean("allowSnooze", false);
        int snoozeMinutes = Math.max(1, payload.optInt("snoozeMinutes", 10));
        int snoozeCountToday = Math.max(0, payload.optInt("snoozeCountToday", 0));
        int maxDailyDismissals = CallGuardState.clampMaxDailyDismissals(
            payload.optInt("maxDailyDismissals", 3)
        );
        boolean hasNextStep = payload.optBoolean("hasNextStep", false);
        String ringtoneMode = payload.optString("ringtoneMode", "system");
        String ringtoneLocalPath = payload.optString("ringtoneLocalPath", "");
        boolean hasStepAudio = payload.optBoolean("hasStepAudio", false);
        String stepsJson = payload.optString("stepsJson", "");
        JSONArray skippedStepIds = payload.optJSONArray("skippedStepIds");

        boolean anotherRealCallActive =
            CallGuardState.isCallLocked
                && !CallGuardState.isPreview
                && CallGuardState.activeCallId != null
                && !CallGuardState.activeCallId.isEmpty()
                && !CallGuardState.activeCallId.equals(callId);

        if (anotherRealCallActive) {
            appendQueuedTrigger(appContext, callId, firedKey, dateStr, isSnooze, skippedStepIds);
            CallAlarmScheduler.markAlarmFired(appContext, alarmKey);
            StayFocusedPlugin.notifyNativeCallTriggered();
            return;
        }

        long gen = ++CallGuardState.lockGeneration;
        CallGuardState.isCallLocked = true;
        CallGuardState.activeCallId = callId;
        CallGuardState.activeTitle = title;
        CallGuardState.activeBody = body;
        CallGuardState.activeStepStatus = "ringing";
        CallGuardState.currentStepIndex = currentStepIndex;
        CallGuardState.totalSteps = totalSteps;
        CallGuardState.stepText = stepText;
        CallGuardState.stepType = stepType;
        CallGuardState.durationMinutes = durationMinutes;
        CallGuardState.timerTargetSec = 0;
        CallGuardState.timerStartedAt = 0L;
        CallGuardState.timerElapsedRealtimeAtStart = 0L;
        CallGuardState.timerBaselineElapsedSec = 0;
        CallGuardState.timerElapsedSec = 0;
        CallGuardState.allowSnooze = allowSnooze;
        CallGuardState.snoozeMinutes = snoozeMinutes;
        CallGuardState.snoozeCountToday = snoozeCountToday;
        CallGuardState.maxDailyDismissals = maxDailyDismissals;
        CallGuardState.draftDismissReason = "";
        CallGuardState.hasNextStep = hasNextStep;
        CallGuardState.dateStr = dateStr;
        CallGuardState.isPreview = false;
        CallGuardState.stepsJson = stepsJson;
        CallGuardState.hasStepAudio = hasStepAudio;
        CallGuardState.ringtoneMode = ringtoneMode;
        CallGuardState.ringtoneLocalPath = ringtoneLocalPath;
        if (payload.has("whitelistedAppsJson")) {
            CallGuardState.whitelistedAppsJson = CallGuardState.normalizeWhitelistedAppsJson(
                payload.optString("whitelistedAppsJson", "[]")
            );
        }
        CallGuardState.clearWhitelistBypass();

        try {
            JSONObject triggerObj = new JSONObject();
            triggerObj.put("callId", callId);
            triggerObj.put("firedKey", firedKey);
            triggerObj.put("dateStr", dateStr);
            triggerObj.put("isSnooze", isSnooze);
            triggerObj.put("currentStepIndex", currentStepIndex);
            triggerObj.put("stepStatus", "ringing");
            triggerObj.put("triggeredAtMs", System.currentTimeMillis());
            if (skippedStepIds != null) {
                triggerObj.put("skippedStepIds", skippedStepIds);
            }
            JSONArray existingQueue = readExistingQueuedCallIds();
            if (existingQueue.length() > 0) {
                triggerObj.put("queuedCallIds", existingQueue);
            }
            CallGuardState.pendingNativeTriggeredCallJson = triggerObj.toString();
        } catch (Throwable ignored) {}

        CallGuardState.persist(appContext);
        CallAlarmScheduler.markAlarmFired(appContext, alarmKey);
        MainActivity.syncWindowFlagsForActiveActivity();

        try {
            Intent serviceIntent = new Intent(appContext, StayFocusedCallService.class);
            serviceIntent.setAction(StayFocusedCallService.ACTION_START_RINGING_CALL);
            serviceIntent.putExtra(StayFocusedCallService.EXTRA_LOCK_GEN, gen);
            serviceIntent.putExtra(StayFocusedCallService.EXTRA_TITLE, title);
            serviceIntent.putExtra(StayFocusedCallService.EXTRA_BODY, body);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appContext.startForegroundService(serviceIntent);
            } else {
                appContext.startService(serviceIntent);
            }
        } catch (Throwable ignored) {}

        IncomingCallActivity.launchFromBackground(appContext);
        StayFocusedPlugin.notifyNativeCallTriggered();
    }

    @SuppressWarnings("deprecation")
    private static void acquireWakeScreenLock(Context appContext) {
        try {
            PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            PowerManager.WakeLock wakeLock = pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                    | PowerManager.ACQUIRE_CAUSES_WAKEUP
                    | PowerManager.ON_AFTER_RELEASE,
                "FocusFlow:CallAlarmWakeLock"
            );
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(SCREEN_WAKE_LOCK_TIMEOUT_MS);
        } catch (Throwable ignored) {}
    }

    private static JSONArray readExistingQueuedCallIds() {
        String existingRaw = CallGuardState.pendingNativeTriggeredCallJson;
        if (existingRaw == null || existingRaw.trim().isEmpty()) {
            return new JSONArray();
        }
        try {
            JSONObject obj = new JSONObject(existingRaw);
            JSONArray q = obj.optJSONArray("queuedCallIds");
            return q != null ? q : new JSONArray();
        } catch (Throwable ignored) {
            return new JSONArray();
        }
    }

    private static void appendQueuedTrigger(
        Context appContext,
        String callId,
        String firedKey,
        String dateStr,
        boolean isSnooze,
        JSONArray skippedStepIds
    ) {
        try {
            String raw = CallGuardState.pendingNativeTriggeredCallJson;
            JSONObject obj = (raw != null && !raw.trim().isEmpty())
                ? new JSONObject(raw)
                : new JSONObject();

            if (!obj.has("callId") || obj.optString("callId", "").isEmpty()) {
                obj.put("callId", CallGuardState.activeCallId);
                obj.put("dateStr", CallGuardState.dateStr);
                obj.put("stepStatus", CallGuardState.activeStepStatus);
                obj.put("triggeredAtMs", System.currentTimeMillis());
            }

            JSONArray queue = obj.optJSONArray("queuedCallIds");
            if (queue == null) queue = new JSONArray();
            boolean alreadyQueued = false;
            for (int i = 0; i < queue.length(); i++) {
                if (callId.equals(queue.optString(i))) {
                    alreadyQueued = true;
                    break;
                }
            }
            if (!alreadyQueued) {
                queue.put(callId);
            }
            obj.put("queuedCallIds", queue);

            JSONArray queuedDetails = obj.optJSONArray("queuedDetails");
            if (queuedDetails == null) queuedDetails = new JSONArray();
            JSONObject detail = new JSONObject();
            detail.put("callId", callId);
            detail.put("firedKey", firedKey);
            detail.put("dateStr", dateStr);
            detail.put("isSnooze", isSnooze);
            if (skippedStepIds != null) detail.put("skippedStepIds", skippedStepIds);
            queuedDetails.put(detail);
            obj.put("queuedDetails", queuedDetails);

            CallGuardState.setPendingNativeTriggeredCallJson(appContext, obj.toString());
        } catch (Throwable ignored) {}
    }
}
