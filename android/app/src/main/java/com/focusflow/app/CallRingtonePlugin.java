package com.focusflow.app;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "CallRingtone")
public class CallRingtonePlugin extends Plugin {

    @PluginMethod
    public void play(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            resolveStartResult(call, false, "context_null");
            return;
        }

        String mode = call.getString("mode", CallGuardState.ringtoneMode);
        String localPath = call.getString("localPath", CallGuardState.ringtoneLocalPath);
        boolean vibrate = Boolean.TRUE.equals(call.getBoolean("vibrate", true));

        boolean started = CallRingtoneController.play(context, mode, localPath, vibrate);
        resolveStartResult(call, started, started ? null : "play_failed");
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context context = getContext();
        CallRingtoneController.stop(context);

        if (context != null
            && StayFocusedCallService.isRunning()
            && CallGuardState.isCallLocked
            && "ringing".equals(CallGuardState.activeStepStatus)) {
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

        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        Context context = getContext();
        boolean keepServiceRinging =
            StayFocusedCallService.isRunning()
                && CallGuardState.isCallLocked
                && !CallGuardState.isPreview
                && "ringing".equals(CallGuardState.activeStepStatus);
        if (!keepServiceRinging) {
            CallRingtoneController.stop(context);
        }
        super.handleOnDestroy();
    }

    private void resolveStartResult(PluginCall call, boolean started, String reason) {
        JSObject ret = new JSObject();
        ret.put("started", started);
        if (reason != null) {
            ret.put("reason", reason);
        }
        call.resolve(ret);
    }
}
