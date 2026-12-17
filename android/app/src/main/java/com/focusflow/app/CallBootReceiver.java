package com.focusflow.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

public class CallBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (action == null) return;

        boolean supported =
            Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || "com.htc.intent.action.QUICKBOOT_POWERON".equals(action);

        if (!supported) return;

        Context appContext = context.getApplicationContext();

        try {
            CallGuardState.restore(appContext);
            CallAlarmScheduler.reschedulePersistedAlarms(appContext);

            if (CallGuardState.isCallLocked && !CallGuardState.isPreview) {
                Intent serviceIntent = new Intent(appContext, StayFocusedCallService.class);
                boolean isRinging = "ringing".equals(CallGuardState.activeStepStatus);
                serviceIntent.setAction(
                    isRinging
                        ? StayFocusedCallService.ACTION_START_RINGING_CALL
                        : StayFocusedCallService.ACTION_START
                );
                serviceIntent.putExtra(StayFocusedCallService.EXTRA_LOCK_GEN, CallGuardState.lockGeneration);
                serviceIntent.putExtra(StayFocusedCallService.EXTRA_TITLE, CallGuardState.activeTitle);
                serviceIntent.putExtra(StayFocusedCallService.EXTRA_BODY, CallGuardState.activeBody);

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    appContext.startForegroundService(serviceIntent);
                } else {
                    appContext.startService(serviceIntent);
                }
            }
        } catch (Throwable ignored) {
            // Direct-boot or locked storage may reject access before user unlock on LOCKED_BOOT_COMPLETED
        }
    }
}
