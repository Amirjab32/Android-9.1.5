package com.focusflow.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "SleepBridge")
public class SleepBridgePlugin extends Plugin {

    private static final String PREFS_NAME = "focusflow_sleep_bridge_prefs";
    private static final String KEY_PENDING_PAYLOADS = "pending_sleep_payloads_json";
    private static final String ACTION_IMPORT_SLEEP = "com.focusflow.app.ACTION_IMPORT_SLEEP";
    private static final int MAX_QUEUED_PAYLOADS = 20;

    private static volatile WeakReference<SleepBridgePlugin> activePluginRef = new WeakReference<>(null);

    @Override
    public void load() {
        super.load();
        activePluginRef = new WeakReference<>(this);
    }

    @Override
    protected void handleOnDestroy() {
        if (activePluginRef.get() == this) {
            activePluginRef = new WeakReference<>(null);
        }
        super.handleOnDestroy();
    }

    public static synchronized boolean handleIncomingIntent(Context context, Intent intent) {
        if (context == null || intent == null) return false;
        String payload = extractSleepPayloadFromIntent(intent);
        if (payload == null || payload.trim().isEmpty()) {
            return false;
        }

        Context appCtx = context.getApplicationContext();
        SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        JSONArray queue;
        try {
            String raw = prefs.getString(KEY_PENDING_PAYLOADS, "[]");
            queue = new JSONArray(raw != null && !raw.trim().isEmpty() ? raw : "[]");
        } catch (Throwable ignored) {
            queue = new JSONArray();
        }

        queue.put(payload.trim());
        while (queue.length() > MAX_QUEUED_PAYLOADS) {
            queue.remove(0);
        }
        prefs.edit().putString(KEY_PENDING_PAYLOADS, queue.toString()).apply();

        SleepBridgePlugin plugin = activePluginRef.get();
        if (plugin != null) {
            try {
                JSObject ev = new JSObject();
                ev.put("count", queue.length());
                plugin.notifyListeners("nativeSleepImport", ev);
            } catch (Throwable ignored) {}
        }
        return true;
    }

    private static String extractSleepPayloadFromIntent(Intent intent) {
        try {
            Uri data = intent.getData();
            if (data != null
                && "focusflow".equalsIgnoreCase(data.getScheme())
                && "sleep".equalsIgnoreCase(data.getHost())) {
                String directPayload = firstNonEmpty(
                    data.getQueryParameter("payload"),
                    data.getQueryParameter("data"),
                    data.getQueryParameter("csv")
                );
                if (directPayload != null) {
                    return directPayload;
                }
                Set<String> names = data.getQueryParameterNames();
                if (names != null && !names.isEmpty()) {
                    JSONObject obj = new JSONObject();
                    for (String name : names) {
                        String val = data.getQueryParameter(name);
                        if (val != null && !val.trim().isEmpty()) {
                            obj.put(name, val.trim());
                        }
                    }
                    if (obj.length() > 0) {
                        if (!obj.has("source")) {
                            obj.put("source", "automate");
                        }
                        return obj.toString();
                    }
                }
            }

            String action = intent.getAction();
            Bundle extras = intent.getExtras();
            if (extras == null) return null;

            String explicitExtra = firstNonEmpty(
                extras.getString("focusflow_sleep_payload"),
                extras.getString("sleep_payload"),
                extras.getString("csv")
            );
            if (explicitExtra != null) {
                return explicitExtra;
            }

            if (ACTION_IMPORT_SLEEP.equals(action)
                || extras.containsKey("bedtime")
                || extras.containsKey("durationMinutes")
                || extras.containsKey("duration_minutes")) {
                String rawPayload = extras.getString("payload");
                if (rawPayload != null && !rawPayload.trim().isEmpty()) {
                    return rawPayload.trim();
                }
                JSONObject obj = new JSONObject();
                String[] keys = new String[] {
                    "date",
                    "bedtime",
                    "wakeTime",
                    "wake_time",
                    "durationMinutes",
                    "duration_minutes",
                    "hours",
                    "deepSleepMinutes",
                    "deep_sleep_minutes",
                    "cycles",
                    "sleepAsRating",
                    "rating",
                    "morningAlertness",
                    "morning_alertness",
                    "alertness",
                    "experimentGroup",
                    "note",
                    "source"
                };
                for (String key : keys) {
                    Object val = extras.get(key);
                    if (val != null && !String.valueOf(val).trim().isEmpty()) {
                        obj.put(key, val);
                    }
                }
                if (obj.length() > 0) {
                    if (!obj.has("source")) {
                        obj.put("source", "automate");
                    }
                    return obj.toString();
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static String firstNonEmpty(String... values) {
        if (values == null) return null;
        for (String v : values) {
            if (v != null && !v.trim().isEmpty()) {
                return v.trim();
            }
        }
        return null;
    }

    @PluginMethod
    public synchronized void consumePendingSleepImport(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("payloadsJson", "[]");
            call.resolve(ret);
            return;
        }
        Context appCtx = context.getApplicationContext();
        SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_PENDING_PAYLOADS, "[]");
        prefs.edit().remove(KEY_PENDING_PAYLOADS).apply();

        JSObject ret = new JSObject();
        ret.put("payloadsJson", raw != null && !raw.trim().isEmpty() ? raw : "[]");
        call.resolve(ret);
    }

    @PluginMethod
    public void checkHealthConnectAvailability(PluginCall call) {
        Context context = getContext();
        boolean sdkSupported = Build.VERSION.SDK_INT >= 34;
        boolean frameworkAvailable = false;
        boolean providerInstalled = false;

        if (context != null) {
            if (sdkSupported) {
                try {
                    Object mgr = context.getSystemService("healthconnect");
                    frameworkAvailable = mgr != null;
                } catch (Throwable ignored) {}
            }

            PackageManager pm = context.getPackageManager();
            if (pm != null) {
                String[] knownPackages = new String[] {
                    "com.google.android.apps.healthdata",
                    "com.android.healthconnect.controller"
                };
                for (String pkg : knownPackages) {
                    try {
                        pm.getPackageInfo(pkg, 0);
                        providerInstalled = true;
                        break;
                    } catch (Throwable ignored) {}
                }
            }
        }

        boolean available = frameworkAvailable || providerInstalled;
        String status = frameworkAvailable
            ? "framework_available"
            : providerInstalled
                ? "app_installed"
                : "not_installed";

        JSObject ret = new JSObject();
        ret.put("available", available);
        ret.put("sdkSupported", sdkSupported);
        ret.put("providerInstalled", providerInstalled);
        ret.put("status", status);
        call.resolve(ret);
    }
}
