package com.focusflow.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

public final class CallGuardState {

    private static final String PREFS_NAME = "focusflow_call_guard_prefs";

    private static final String KEY_IS_CALL_LOCKED = "isCallLocked";
    private static final String KEY_LOCK_GENERATION = "lockGeneration";
    private static final String KEY_ACTIVE_CALL_ID = "activeCallId";
    private static final String KEY_ACTIVE_TITLE = "activeTitle";
    private static final String KEY_ACTIVE_BODY = "activeBody";
    private static final String KEY_ACTIVE_STEP_STATUS = "activeStepStatus";
    private static final String KEY_CURRENT_STEP_INDEX = "currentStepIndex";
    private static final String KEY_TOTAL_STEPS = "totalSteps";
    private static final String KEY_STEP_TEXT = "stepText";
    private static final String KEY_STEP_TYPE = "stepType";
    private static final String KEY_DURATION_MINUTES = "durationMinutes";
    private static final String KEY_TIMER_TARGET_SEC = "timerTargetSec";
    private static final String KEY_TIMER_STARTED_AT = "timerStartedAt";
    private static final String KEY_TIMER_ELAPSED_RT_AT_START = "timerElapsedRealtimeAtStart";
    private static final String KEY_TIMER_BASELINE_ELAPSED_SEC = "timerBaselineElapsedSec";
    private static final String KEY_TIMER_ELAPSED_SEC = "timerElapsedSec";
    private static final String KEY_ALLOW_SNOOZE = "allowSnooze";
    private static final String KEY_SNOOZE_MINUTES = "snoozeMinutes";
    private static final String KEY_HAS_NEXT_STEP = "hasNextStep";
    private static final String KEY_DATE_STR = "dateStr";
    private static final String KEY_IS_PREVIEW = "isPreview";
    private static final String KEY_STEPS_JSON = "stepsJson";
    private static final String KEY_HAS_STEP_AUDIO = "hasStepAudio";
    private static final String KEY_RINGTONE_MODE = "ringtoneMode";
    private static final String KEY_RINGTONE_LOCAL_PATH = "ringtoneLocalPath";
    private static final String KEY_PENDING_NATIVE_TRIGGER_JSON = "pendingNativeTriggeredCallJson";
    private static final String KEY_PENDING_ACTIONS_JSON = "pendingActionsJson";
    private static final String KEY_SNOOZE_COUNT_TODAY = "snoozeCountToday";
    private static final String KEY_MAX_DAILY_DISMISSALS = "maxDailyDismissals";
    private static final String KEY_DRAFT_DISMISS_REASON = "draftDismissReason";
    private static final String KEY_WHITELISTED_APPS_JSON = "whitelistedAppsJson";

    public static final String DEFAULT_TITLE = "تماس صوتی فعال FocusFlow";
    public static final String DEFAULT_BODY = "برای ادامه و تکمیل مراحل تماس به برنامه بازگردید.";
    public static final String FOCUSFLOW_PACKAGE = "com.focusflow.app";
    public static final long WHITELIST_BYPASS_DURATION_MS = 90_000L;

    public static volatile boolean isCallLocked = false;
    public static volatile boolean isMainUiResumed = false;
    public static volatile boolean hasMainWindowFocus = false;
    public static volatile boolean isMainUiVisible = false;
    public static volatile boolean isIncomingCallActivityVisible = false;
    public static volatile long guidedViewsTransitionUntilMs = 0L;
    public static volatile long whitelistBypassUntilMs = 0L;
    public static volatile String activeWhitelistPackage = "";
    public static volatile String activeWhitelistLabel = "";
    public static volatile long lockGeneration = 0L;
    public static volatile String activeCallId = "";
    public static volatile String activeTitle = DEFAULT_TITLE;
    public static volatile String activeBody = DEFAULT_BODY;
    public static volatile String activeStepStatus = "";
    public static volatile int currentStepIndex = 0;
    public static volatile int totalSteps = 0;
    public static volatile String stepText = "";
    public static volatile String stepType = "confirm";
    public static volatile int durationMinutes = 5;
    public static volatile int timerTargetSec = 0;
    public static volatile long timerStartedAt = 0L;
    public static volatile long timerElapsedRealtimeAtStart = 0L;
    public static volatile int timerBaselineElapsedSec = 0;
    public static volatile int timerElapsedSec = 0;
    public static volatile boolean allowSnooze = false;
    public static volatile int snoozeMinutes = 10;
    public static volatile boolean hasNextStep = false;
    public static volatile String dateStr = "";
    public static volatile boolean isPreview = false;
    public static volatile String stepsJson = "";
    public static volatile boolean hasStepAudio = false;
    public static volatile String ringtoneMode = "system";
    public static volatile String ringtoneLocalPath = "";
    public static volatile String pendingNativeTriggeredCallJson = "";
    public static volatile String pendingActionsJson = "";
    public static volatile int snoozeCountToday = 0;
    public static volatile int maxDailyDismissals = 3;
    public static volatile String draftDismissReason = "";
    public static volatile String whitelistedAppsJson = "[]";

    private CallGuardState() {}

    public static void updateMainUiVisibility() {
        isMainUiVisible = isMainUiResumed;
    }

    public static synchronized void persist(Context context) {
        if (context == null) return;
        try {
            SharedPreferences prefs = context
                .getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putBoolean(KEY_IS_CALL_LOCKED, isCallLocked)
                .putLong(KEY_LOCK_GENERATION, lockGeneration)
                .putString(KEY_ACTIVE_CALL_ID, nonNull(activeCallId, ""))
                .putString(KEY_ACTIVE_TITLE, nonNull(activeTitle, DEFAULT_TITLE))
                .putString(KEY_ACTIVE_BODY, nonNull(activeBody, DEFAULT_BODY))
                .putString(KEY_ACTIVE_STEP_STATUS, nonNull(activeStepStatus, ""))
                .putInt(KEY_CURRENT_STEP_INDEX, Math.max(0, currentStepIndex))
                .putInt(KEY_TOTAL_STEPS, Math.max(0, totalSteps))
                .putString(KEY_STEP_TEXT, nonNull(stepText, ""))
                .putString(KEY_STEP_TYPE, nonNull(stepType, "confirm"))
                .putInt(KEY_DURATION_MINUTES, Math.max(1, durationMinutes))
                .putInt(KEY_TIMER_TARGET_SEC, Math.max(0, timerTargetSec))
                .putLong(KEY_TIMER_STARTED_AT, Math.max(0L, timerStartedAt))
                .putLong(KEY_TIMER_ELAPSED_RT_AT_START, Math.max(0L, timerElapsedRealtimeAtStart))
                .putInt(KEY_TIMER_BASELINE_ELAPSED_SEC, Math.max(0, timerBaselineElapsedSec))
                .putInt(KEY_TIMER_ELAPSED_SEC, Math.max(0, timerElapsedSec))
                .putBoolean(KEY_ALLOW_SNOOZE, allowSnooze)
                .putInt(KEY_SNOOZE_MINUTES, Math.max(1, snoozeMinutes))
                .putBoolean(KEY_HAS_NEXT_STEP, hasNextStep)
                .putString(KEY_DATE_STR, nonNull(dateStr, ""))
                .putBoolean(KEY_IS_PREVIEW, isPreview)
                .putString(KEY_STEPS_JSON, nonNull(stepsJson, ""))
                .putBoolean(KEY_HAS_STEP_AUDIO, hasStepAudio)
                .putString(KEY_RINGTONE_MODE, nonNull(ringtoneMode, "system"))
                .putString(KEY_RINGTONE_LOCAL_PATH, nonNull(ringtoneLocalPath, ""))
                .putString(KEY_PENDING_NATIVE_TRIGGER_JSON, nonNull(pendingNativeTriggeredCallJson, ""))
                .putString(KEY_PENDING_ACTIONS_JSON, nonNull(pendingActionsJson, ""))
                .putInt(KEY_SNOOZE_COUNT_TODAY, Math.max(0, snoozeCountToday))
                .putInt(KEY_MAX_DAILY_DISMISSALS, clampMaxDailyDismissals(maxDailyDismissals))
                .putString(KEY_DRAFT_DISMISS_REASON, nonNull(draftDismissReason, ""))
                .putString(KEY_WHITELISTED_APPS_JSON, nonNull(whitelistedAppsJson, "[]"))
                .commit();
        } catch (Throwable ignored) {}
    }

    public static synchronized void restore(Context context) {
        if (context == null) return;
        try {
            SharedPreferences prefs = context
                .getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (prefs.contains(KEY_WHITELISTED_APPS_JSON)) {
                whitelistedAppsJson = normalizeWhitelistedAppsJson(
                    prefs.getString(KEY_WHITELISTED_APPS_JSON, "[]")
                );
            }
            if (!prefs.contains(KEY_IS_CALL_LOCKED)
                && !prefs.contains(KEY_PENDING_NATIVE_TRIGGER_JSON)
                && !prefs.contains(KEY_PENDING_ACTIONS_JSON)) {
                return;
            }
            isCallLocked = prefs.getBoolean(KEY_IS_CALL_LOCKED, false);
            lockGeneration = prefs.getLong(KEY_LOCK_GENERATION, lockGeneration);
            activeCallId = nonNull(prefs.getString(KEY_ACTIVE_CALL_ID, ""), "");
            activeTitle = nonNull(prefs.getString(KEY_ACTIVE_TITLE, DEFAULT_TITLE), DEFAULT_TITLE);
            activeBody = nonNull(prefs.getString(KEY_ACTIVE_BODY, DEFAULT_BODY), DEFAULT_BODY);
            activeStepStatus = nonNull(prefs.getString(KEY_ACTIVE_STEP_STATUS, ""), "");
            currentStepIndex = Math.max(0, prefs.getInt(KEY_CURRENT_STEP_INDEX, 0));
            totalSteps = Math.max(0, prefs.getInt(KEY_TOTAL_STEPS, 0));
            stepText = nonNull(prefs.getString(KEY_STEP_TEXT, ""), "");
            stepType = nonNull(prefs.getString(KEY_STEP_TYPE, "confirm"), "confirm");
            durationMinutes = Math.max(1, prefs.getInt(KEY_DURATION_MINUTES, 5));
            timerTargetSec = Math.max(0, prefs.getInt(KEY_TIMER_TARGET_SEC, 0));
            timerStartedAt = Math.max(0L, prefs.getLong(KEY_TIMER_STARTED_AT, 0L));
            timerElapsedRealtimeAtStart = Math.max(0L, prefs.getLong(KEY_TIMER_ELAPSED_RT_AT_START, 0L));
            timerBaselineElapsedSec = Math.max(0, prefs.getInt(KEY_TIMER_BASELINE_ELAPSED_SEC, 0));
            timerElapsedSec = Math.max(0, prefs.getInt(KEY_TIMER_ELAPSED_SEC, 0));
            allowSnooze = prefs.getBoolean(KEY_ALLOW_SNOOZE, false);
            snoozeMinutes = Math.max(1, prefs.getInt(KEY_SNOOZE_MINUTES, 10));
            hasNextStep = prefs.getBoolean(KEY_HAS_NEXT_STEP, false);
            dateStr = nonNull(prefs.getString(KEY_DATE_STR, ""), "");
            isPreview = prefs.getBoolean(KEY_IS_PREVIEW, false);
            stepsJson = nonNull(prefs.getString(KEY_STEPS_JSON, ""), "");
            hasStepAudio = prefs.getBoolean(KEY_HAS_STEP_AUDIO, false);
            ringtoneMode = nonNull(prefs.getString(KEY_RINGTONE_MODE, "system"), "system");
            ringtoneLocalPath = nonNull(prefs.getString(KEY_RINGTONE_LOCAL_PATH, ""), "");
            pendingNativeTriggeredCallJson = nonNull(
                prefs.getString(KEY_PENDING_NATIVE_TRIGGER_JSON, ""),
                ""
            );
            pendingActionsJson = nonNull(prefs.getString(KEY_PENDING_ACTIONS_JSON, ""), "");
            snoozeCountToday = Math.max(0, prefs.getInt(KEY_SNOOZE_COUNT_TODAY, 0));
            maxDailyDismissals = clampMaxDailyDismissals(prefs.getInt(KEY_MAX_DAILY_DISMISSALS, 3));
            draftDismissReason = nonNull(prefs.getString(KEY_DRAFT_DISMISS_REASON, ""), "");
        } catch (Throwable ignored) {}
    }

    public static synchronized void clearLock(Context context) {
        lockGeneration++;
        isCallLocked = false;
        activeCallId = "";
        activeTitle = DEFAULT_TITLE;
        activeBody = DEFAULT_BODY;
        activeStepStatus = "";
        currentStepIndex = 0;
        totalSteps = 0;
        stepText = "";
        stepType = "confirm";
        durationMinutes = 5;
        timerTargetSec = 0;
        timerStartedAt = 0L;
        timerElapsedRealtimeAtStart = 0L;
        timerBaselineElapsedSec = 0;
        timerElapsedSec = 0;
        allowSnooze = false;
        snoozeMinutes = 10;
        hasNextStep = false;
        dateStr = "";
        isPreview = false;
        stepsJson = "";
        hasStepAudio = false;
        ringtoneLocalPath = "";
        snoozeCountToday = 0;
        maxDailyDismissals = 3;
        draftDismissReason = "";
        clearWhitelistBypass();
        persist(context);
    }

    public static void clearWhitelistBypass() {
        whitelistBypassUntilMs = 0L;
        activeWhitelistPackage = "";
        activeWhitelistLabel = "";
    }

    public static boolean isWhitelistBypassActive() {
        return isCallLocked
            && !isPreview
            && whitelistBypassUntilMs > 0L
            && android.os.SystemClock.elapsedRealtime() < whitelistBypassUntilMs;
    }

    public static int getRemainingWhitelistBypassSeconds() {
        if (!isWhitelistBypassActive()) return 0;
        long remMs = whitelistBypassUntilMs - android.os.SystemClock.elapsedRealtime();
        return Math.max(0, (int) ((remMs + 999L) / 1000L));
    }

    public static synchronized void setPendingNativeTriggeredCallJson(Context context, String json) {
        pendingNativeTriggeredCallJson = json != null ? json : "";
        persist(context);
    }

    public static synchronized String consumePendingNativeTriggeredCallJson(Context context) {
        restore(context);
        String out = pendingNativeTriggeredCallJson != null ? pendingNativeTriggeredCallJson : "";
        if (!out.isEmpty()) {
            pendingNativeTriggeredCallJson = "";
            persist(context);
        }
        return out;
    }

    public static synchronized void appendPendingAction(Context context, JSONObject actionObj) {
        if (context == null || actionObj == null) return;
        restore(context);
        JSONArray arr;
        try {
            arr = (pendingActionsJson != null && !pendingActionsJson.trim().isEmpty())
                ? new JSONArray(pendingActionsJson)
                : new JSONArray();
        } catch (Throwable ignored) {
            arr = new JSONArray();
        }
        arr.put(actionObj);
        pendingActionsJson = arr.toString();
        persist(context);
    }

    public static synchronized String consumePendingActionsJson(Context context) {
        restore(context);
        String out = pendingActionsJson != null ? pendingActionsJson : "";
        if (!out.isEmpty()) {
            pendingActionsJson = "";
            persist(context);
        }
        return out;
    }

    public static synchronized boolean advanceToNextStepFromStepsJson(Context context) {
        if (stepsJson == null || stepsJson.trim().isEmpty()) {
            return false;
        }
        try {
            JSONArray arr = new JSONArray(stepsJson);
            int nextPos = -1;
            JSONObject nextObj = null;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                int idx = item.optInt("stepIndex", i);
                boolean skipped = item.optBoolean("skipped", false);
                if (idx > currentStepIndex && !skipped) {
                    nextPos = i;
                    nextObj = item;
                    break;
                }
            }
            if (nextObj == null) {
                return false;
            }

            int nextStepIdx = nextObj.optInt("stepIndex", nextPos);
            boolean anotherAfter = false;
            for (int j = nextPos + 1; j < arr.length(); j++) {
                JSONObject after = arr.optJSONObject(j);
                if (after != null && !after.optBoolean("skipped", false)) {
                    anotherAfter = true;
                    break;
                }
            }

            currentStepIndex = Math.max(0, nextStepIdx);
            stepText = nonNull(nextObj.optString("text", ""), "");
            stepType = nonNull(nextObj.optString("stepType", "confirm"), "confirm");
            durationMinutes = Math.max(1, nextObj.optInt("durationMinutes", 5));
            hasStepAudio = nextObj.optBoolean("hasStepAudio", false);
            hasNextStep = anotherAfter;
            activeStepStatus = "active_step";
            timerTargetSec = 0;
            timerStartedAt = 0L;
            timerElapsedRealtimeAtStart = 0L;
            timerBaselineElapsedSec = 0;
            timerElapsedSec = 0;
            draftDismissReason = "";
            persist(context);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static int clampMaxDailyDismissals(int value) {
        if (value <= 0) return 3;
        return Math.min(10, Math.max(1, value));
    }

    public static int countValidDismissLines(String reason) {
        if (reason == null || reason.trim().isEmpty()) return 0;
        String[] lines = reason.split("\\r?\\n", -1);
        int count = 0;
        for (String line : lines) {
            if (line != null && line.trim().length() >= 5) {
                count++;
            }
        }
        return count;
    }

    public static int countDismissTrimmedChars(String reason) {
        if (reason == null || reason.isEmpty()) return 0;
        String[] lines = reason.split("\\r?\\n", -1);
        int total = 0;
        for (String line : lines) {
            if (line != null) {
                total += line.trim().length();
            }
        }
        return total;
    }

    public static String validateDismissReason(String reason) {
        int validLines = countValidDismissLines(reason);
        int totalTrimmed = countDismissTrimmedChars(reason);
        if (validLines < 3) {
            return "حداقل ۳ خط غیرخالی و معتبر (هر خط حداقل ۵ کاراکتر) درباره علت لغو بنویسید.";
        }
        if (totalTrimmed < 30) {
            return "توضیح باید در مجموع حداقل ۳۰ کاراکتر متن واقعی داشته باشد.";
        }
        return null;
    }

    private static final Pattern PACKAGE_NAME_PATTERN =
        Pattern.compile("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+$");

    public static final class WhitelistedApp {
        public final String packageName;
        public final String label;

        public WhitelistedApp(String packageName, String label) {
            this.packageName = packageName;
            this.label = label;
        }
    }

    public static boolean isValidPackageName(String packageName) {
        if (packageName == null) return false;
        String trimmed = packageName.trim();
        return !trimmed.isEmpty()
            && trimmed.length() <= 160
            && !FOCUSFLOW_PACKAGE.equals(trimmed)
            && PACKAGE_NAME_PATTERN.matcher(trimmed).matches();
    }

    public static List<WhitelistedApp> parseWhitelistedAppsFromRaw(String rawJson) {
        List<WhitelistedApp> out = new ArrayList<>();
        if (rawJson == null || rawJson.trim().isEmpty()) {
            return out;
        }
        try {
            JSONArray arr = new JSONArray(rawJson);
            Set<String> seen = new HashSet<>();
            for (int i = 0; i < arr.length() && out.size() < 40; i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                String pkg = nonNull(item.optString("packageName", ""), "").trim();
                if (!isValidPackageName(pkg) || seen.contains(pkg)) continue;
                seen.add(pkg);
                String lbl = nonNull(item.optString("label", ""), "").trim();
                if (lbl.isEmpty()) lbl = pkg;
                if (lbl.length() > 80) lbl = lbl.substring(0, 80);
                out.add(new WhitelistedApp(pkg, lbl));
            }
        } catch (Throwable ignored) {}
        return out;
    }

    public static String normalizeWhitelistedAppsJson(String rawJson) {
        List<WhitelistedApp> list = parseWhitelistedAppsFromRaw(rawJson);
        JSONArray out = new JSONArray();
        for (WhitelistedApp item : list) {
            try {
                JSONObject obj = new JSONObject();
                obj.put("packageName", item.packageName);
                obj.put("label", item.label);
                out.put(obj);
            } catch (Throwable ignored) {}
        }
        return out.toString();
    }

    public static List<WhitelistedApp> parseWhitelistedApps() {
        return parseWhitelistedAppsFromRaw(whitelistedAppsJson);
    }

    public static WhitelistedApp findWhitelistedApp(String packageName) {
        if (packageName == null) return null;
        String target = packageName.trim();
        if (target.isEmpty()) return null;
        for (WhitelistedApp item : parseWhitelistedApps()) {
            if (item.packageName.equals(target)) {
                return item;
            }
        }
        return null;
    }

    private static String nonNull(String value, String fallback) {
        return value != null ? value : fallback;
    }
}
