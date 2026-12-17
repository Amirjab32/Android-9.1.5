package com.focusflow.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;

public final class CallAlarmScheduler {

    private static final String PREFS_NAME = "focusflow_call_alarms_prefs";
    private static final String KEY_SCHEDULED_ALARMS_JSON = "scheduled_alarms_json";
    private static final String KEY_SCHEDULED_REQUEST_CODES = "scheduled_request_codes_json";

    public static final String ACTION_TRIGGER_CALL_ALARM = "com.focusflow.app.ACTION_TRIGGER_CALL_ALARM";
    public static final String EXTRA_ALARM_JSON = "extra_alarm_json";

    private CallAlarmScheduler() {}

    public static synchronized int replaceAndScheduleAll(Context context, String alarmsJson) {
        if (context == null) return 0;
        Context appContext = context.getApplicationContext();

        cancelPreviouslyScheduled(appContext);

        JSONArray inputArray;
        try {
            inputArray = new JSONArray(alarmsJson != null && !alarmsJson.trim().isEmpty() ? alarmsJson : "[]");
        } catch (Throwable ignored) {
            inputArray = new JSONArray();
        }

        long nowMs = System.currentTimeMillis();
        JSONArray validAlarms = new JSONArray();
        JSONArray requestCodes = new JSONArray();
        int scheduledCount = 0;

        for (int i = 0; i < inputArray.length(); i++) {
            JSONObject item = inputArray.optJSONObject(i);
            if (item == null) continue;
            String callId = item.optString("callId", "").trim();
            long triggerAtMs = item.optLong("triggerAtMs", 0L);
            int requestCode = item.optInt("requestCode", 0);
            if (callId.isEmpty() || triggerAtMs <= nowMs - 5000L || requestCode == 0) {
                continue;
            }
            validAlarms.put(item);
            requestCodes.put(requestCode);
            if (scheduleSingleAlarm(appContext, item, nowMs)) {
                scheduledCount++;
            }
        }

        SharedPreferences prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(KEY_SCHEDULED_ALARMS_JSON, validAlarms.toString())
            .putString(KEY_SCHEDULED_REQUEST_CODES, requestCodes.toString())
            .commit();

        return scheduledCount;
    }

    public static synchronized int reschedulePersistedAlarms(Context context) {
        if (context == null) return 0;
        Context appContext = context.getApplicationContext();
        SharedPreferences prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_SCHEDULED_ALARMS_JSON, "[]");

        JSONArray inputArray;
        try {
            inputArray = new JSONArray(raw != null ? raw : "[]");
        } catch (Throwable ignored) {
            inputArray = new JSONArray();
        }

        long nowMs = System.currentTimeMillis();
        JSONArray keptAlarms = new JSONArray();
        JSONArray requestCodes = new JSONArray();
        int scheduledCount = 0;

        for (int i = 0; i < inputArray.length(); i++) {
            JSONObject item = inputArray.optJSONObject(i);
            if (item == null) continue;
            String callId = item.optString("callId", "").trim();
            long triggerAtMs = item.optLong("triggerAtMs", 0L);
            int requestCode = item.optInt("requestCode", 0);
            if (callId.isEmpty() || triggerAtMs <= nowMs - 30_000L || requestCode == 0) {
                continue;
            }
            keptAlarms.put(item);
            requestCodes.put(requestCode);
            if (scheduleSingleAlarm(appContext, item, nowMs)) {
                scheduledCount++;
            }
        }

        prefs.edit()
            .putString(KEY_SCHEDULED_ALARMS_JSON, keptAlarms.toString())
            .putString(KEY_SCHEDULED_REQUEST_CODES, requestCodes.toString())
            .commit();

        return scheduledCount;
    }

    public static synchronized void markAlarmFired(Context context, String alarmKey) {
        if (context == null || alarmKey == null || alarmKey.trim().isEmpty()) return;
        Context appContext = context.getApplicationContext();
        SharedPreferences prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_SCHEDULED_ALARMS_JSON, "[]");
        try {
            JSONArray current = new JSONArray(raw != null ? raw : "[]");
            JSONArray next = new JSONArray();
            JSONArray nextCodes = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item == null) continue;
                String itemKey = item.optString("alarmKey", "");
                if (alarmKey.equals(itemKey)) {
                    continue;
                }
                next.put(item);
                int rc = item.optInt("requestCode", 0);
                if (rc != 0) nextCodes.put(rc);
            }
            prefs.edit()
                .putString(KEY_SCHEDULED_ALARMS_JSON, next.toString())
                .putString(KEY_SCHEDULED_REQUEST_CODES, nextCodes.toString())
                .commit();
        } catch (Throwable ignored) {}
    }

    public static synchronized boolean scheduleNativeSnoozeAlarm(Context context, long snoozeUntilMs) {
        if (context == null || CallGuardState.activeCallId == null || CallGuardState.activeCallId.trim().isEmpty()) {
            return false;
        }
        Context appContext = context.getApplicationContext();
        long nowMs = System.currentTimeMillis();
        long safeTriggerAtMs = Math.max(snoozeUntilMs, nowMs + 1000L);
        String callId = CallGuardState.activeCallId.trim();
        String alarmKey = "snooze_" + callId;
        int requestCode = 1_985_000_000 + (Math.abs(callId.hashCode()) % 500_000);

        try {
            JSONObject item = new JSONObject();
            item.put("alarmKey", alarmKey);
            item.put("requestCode", requestCode);
            item.put("triggerAtMs", safeTriggerAtMs);
            item.put("callId", callId);
            item.put("title", CallGuardState.activeTitle);
            item.put("body", "زمان تعویق تماس تمام شد؛ برای پاسخ وارد برنامه شوید.");
            item.put("firedKey", "snooze_" + CallGuardState.dateStr + "_" + (safeTriggerAtMs / 60000L));
            item.put("dateStr", CallGuardState.dateStr);
            item.put("isSnooze", true);
            item.put("currentStepIndex", CallGuardState.currentStepIndex);
            item.put("totalSteps", CallGuardState.totalSteps);
            item.put("stepText", CallGuardState.stepText);
            item.put("stepType", CallGuardState.stepType);
            item.put("durationMinutes", CallGuardState.durationMinutes);
            item.put("allowSnooze", CallGuardState.allowSnooze);
            item.put("snoozeMinutes", CallGuardState.snoozeMinutes);
            item.put("snoozeCountToday", Math.max(0, CallGuardState.snoozeCountToday));
            item.put("maxDailyDismissals", CallGuardState.clampMaxDailyDismissals(CallGuardState.maxDailyDismissals));
            item.put("hasNextStep", CallGuardState.hasNextStep);
            item.put("ringtoneMode", CallGuardState.ringtoneMode);
            item.put("ringtoneLocalPath", CallGuardState.ringtoneLocalPath);
            item.put("hasStepAudio", CallGuardState.hasStepAudio);
            item.put("stepsJson", CallGuardState.stepsJson);
            item.put(
                "whitelistedAppsJson",
                CallGuardState.normalizeWhitelistedAppsJson(CallGuardState.whitelistedAppsJson)
            );

            SharedPreferences prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString(KEY_SCHEDULED_ALARMS_JSON, "[]");
            JSONArray current = new JSONArray(raw != null ? raw : "[]");
            JSONArray next = new JSONArray();
            JSONArray nextCodes = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject existing = current.optJSONObject(i);
                if (existing == null) continue;
                if (alarmKey.equals(existing.optString("alarmKey", ""))) continue;
                next.put(existing);
                int rc = existing.optInt("requestCode", 0);
                if (rc != 0) nextCodes.put(rc);
            }
            next.put(item);
            nextCodes.put(requestCode);

            boolean scheduled = scheduleSingleAlarm(appContext, item, nowMs);
            prefs.edit()
                .putString(KEY_SCHEDULED_ALARMS_JSON, next.toString())
                .putString(KEY_SCHEDULED_REQUEST_CODES, nextCodes.toString())
                .commit();
            return scheduled;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void cancelPreviouslyScheduled(Context appContext) {
        AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        SharedPreferences prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String rawCodes = prefs.getString(KEY_SCHEDULED_REQUEST_CODES, "[]");
        try {
            JSONArray codes = new JSONArray(rawCodes != null ? rawCodes : "[]");
            int piFlags = PendingIntent.FLAG_NO_CREATE;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            for (int i = 0; i < codes.length(); i++) {
                int requestCode = codes.optInt(i, 0);
                if (requestCode == 0) continue;
                Intent intent = buildReceiverIntent(appContext, requestCode, null);
                PendingIntent existing = PendingIntent.getBroadcast(appContext, requestCode, intent, piFlags);
                if (existing != null) {
                    try {
                        am.cancel(existing);
                    } catch (Throwable ignored) {}
                    try {
                        existing.cancel();
                    } catch (Throwable ignored) {}
                }
            }
        } catch (Throwable ignored) {}
    }

    private static boolean scheduleSingleAlarm(Context appContext, JSONObject item, long nowMs) {
        AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;

        int requestCode = item.optInt("requestCode", 0);
        long rawTriggerAtMs = item.optLong("triggerAtMs", 0L);
        if (requestCode == 0 || rawTriggerAtMs <= 0L) return false;
        long triggerAtMs = Math.max(rawTriggerAtMs, nowMs + 300L);

        Intent receiverIntent = buildReceiverIntent(appContext, requestCode, item.toString());
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent broadcastPi = PendingIntent.getBroadcast(
            appContext,
            requestCode,
            receiverIntent,
            piFlags
        );

        Intent showActivityIntent = new Intent(appContext, MainActivity.class);
        showActivityIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
        );
        PendingIntent showPi = PendingIntent.getActivity(
            appContext,
            requestCode,
            showActivityIntent,
            piFlags
        );

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerAtMs, showPi);
                am.setAlarmClock(info, broadcastPi);
                return true;
            }
        } catch (Throwable ignored) {
            // Fall back to exact while-idle below
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, broadcastPi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, broadcastPi);
            }
            return true;
        } catch (Throwable ignored) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, broadcastPi);
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, broadcastPi);
                }
                return true;
            } catch (Throwable ignored2) {
                return false;
            }
        }
    }

    private static Intent buildReceiverIntent(Context appContext, int requestCode, String alarmJson) {
        Intent intent = new Intent(appContext, CallAlarmReceiver.class);
        intent.setAction(ACTION_TRIGGER_CALL_ALARM);
        intent.setData(Uri.parse("focusflow://call_alarm/" + requestCode));
        if (alarmJson != null) {
            intent.putExtra(EXTRA_ALARM_JSON, alarmJson);
        }
        return intent;
    }
}
