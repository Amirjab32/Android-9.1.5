package com.focusflow.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {

    private static volatile WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    @Override
    public void onCreate(Bundle savedInstanceState) {
        CallGuardState.restore(getApplicationContext());
        registerPlugin(CallRingtonePlugin.class);
        registerPlugin(StayFocusedPlugin.class);
        registerPlugin(SleepBridgePlugin.class);
        super.onCreate(savedInstanceState);
        SleepBridgePlugin.handleIncomingIntent(getApplicationContext(), getIntent());
        activeInstance = new WeakReference<>(this);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        syncCallWindowFlags();

        if (!CallGuardState.isCallLocked) {
            StayFocusedCallService.cancelServiceNotifications(getApplicationContext());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        SleepBridgePlugin.handleIncomingIntent(getApplicationContext(), intent);
        CallGuardState.restore(getApplicationContext());
        syncCallWindowFlags();

        boolean fromAlarm = intent != null && intent.getBooleanExtra("focusflow_from_call_alarm", false);
        boolean hasPending = CallGuardState.pendingNativeTriggeredCallJson != null
            && !CallGuardState.pendingNativeTriggeredCallJson.trim().isEmpty();
        if (fromAlarm || hasPending) {
            StayFocusedPlugin.notifyNativeCallTriggered();
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        activeInstance = new WeakReference<>(this);

        CallGuardState.isMainUiResumed = true;
        CallGuardState.hasMainWindowFocus = hasWindowFocus();
        CallGuardState.updateMainUiVisibility();
        CallGuardState.clearWhitelistBypass();
        syncCallWindowFlags();

        Context appCtx = getApplicationContext();
        StayFocusedOverlayManager.hideWhitelistReturnPill(appCtx);
        StayFocusedOverlayManager.hideOverlay(appCtx);

        if (CallGuardState.isCallLocked
            && !CallGuardState.isPreview
            && !"guided_views".equals(CallGuardState.activeStepStatus)
            && isDeviceKeyguardLocked(appCtx)) {
            IncomingCallActivity.launchFromBackground(appCtx);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        CallGuardState.hasMainWindowFocus = hasFocus;
        CallGuardState.updateMainUiVisibility();

        if (CallGuardState.isMainUiVisible) {
            StayFocusedOverlayManager.hideOverlay(getApplicationContext());
        }
    }

    @Override
    public void onPause() {
        CallGuardState.isMainUiResumed = false;
        CallGuardState.updateMainUiVisibility();
        super.onPause();
        Context appCtx = getApplicationContext();
        if (isChangingConfigurations()) {
            StayFocusedOverlayManager.syncState(appCtx);
        } else if (CallGuardState.isWhitelistBypassActive()) {
            StayFocusedOverlayManager.hideOverlay(appCtx);
            StayFocusedOverlayManager.showWhitelistReturnPill(appCtx);
        } else if (!CallGuardState.isIncomingCallActivityVisible
            && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs
            && !isDeviceKeyguardLocked(appCtx)) {
            StayFocusedOverlayManager.enforceIfLocked(appCtx);
        }
    }

    @Override
    public void onStop() {
        CallGuardState.isMainUiResumed = false;
        CallGuardState.hasMainWindowFocus = false;
        CallGuardState.updateMainUiVisibility();
        super.onStop();
        Context appCtx = getApplicationContext();
        if (isChangingConfigurations()) {
            StayFocusedOverlayManager.syncState(appCtx);
        } else if (CallGuardState.isWhitelistBypassActive()) {
            StayFocusedOverlayManager.hideOverlay(appCtx);
            StayFocusedOverlayManager.showWhitelistReturnPill(appCtx);
        } else if (!CallGuardState.isIncomingCallActivityVisible
            && SystemClock.elapsedRealtime() >= CallGuardState.guidedViewsTransitionUntilMs
            && !isDeviceKeyguardLocked(appCtx)) {
            StayFocusedOverlayManager.enforceIfLocked(appCtx);
        }
    }

    @Override
    public void onDestroy() {
        if (activeInstance.get() == this) {
            activeInstance = new WeakReference<>(null);
        }
        CallGuardState.isMainUiResumed = false;
        CallGuardState.hasMainWindowFocus = false;
        CallGuardState.updateMainUiVisibility();
        if (!isChangingConfigurations() && !CallGuardState.isCallLocked) {
            StayFocusedOverlayManager.hideOverlay(getApplicationContext());
        }
        super.onDestroy();
    }

    public static boolean isDeviceKeyguardLocked(Context context) {
        if (context == null) return false;
        try {
            KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isKeyguardLocked();
        } catch (Throwable ignored) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    public void syncCallWindowFlags() {
        try {
            if (CallGuardState.isCallLocked) {
                getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                );
            } else {
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        } catch (Throwable ignored) {}
    }

    public static void syncWindowFlagsForActiveActivity() {
        final MainActivity act = activeInstance.get();
        if (act == null || act.isFinishing() || act.isDestroyed()) return;
        try {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    act.syncCallWindowFlags();
                }
            });
        } catch (Throwable ignored) {}
    }
}
