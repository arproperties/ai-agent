package co.jnrpro.staff;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** What the page asks of the phone (client/src/lib/phoneApp.js), next to the location. */
@CapacitorPlugin(name = "Phone")
public class PhonePlugin extends Plugin {

    @PluginMethod
    public void begin(PluginCall call) {
        String url = call.getString("url");
        String key = call.getString("key");
        // The key goes to the site this app is for, and nowhere else.
        if (url == null || key == null || getBridge().getServerUrl() == null || !url.startsWith(getBridge().getServerUrl() + "/")) {
            call.reject("Nothing to begin with");
            return;
        }
        JobBell.begin(getContext(), url, key, call.getString("restarted"), call.getString("signIn"), call.getString("jobs"), call.getString("notices"));
        call.resolve();
    }

    @PluginMethod
    public void end(PluginCall call) {
        JobBell.end(getContext());
        call.resolve();
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject out = new JSObject();
        out.put("build", BuildConfig.VERSION_CODE);
        out.put("version", BuildConfig.VERSION_NAME);
        out.put("unlimited", unlimited());
        call.resolve(out);
    }

    /** Some phones put an app they have not seen for a while to sleep, location and all. This asks them not to, once. */
    @SuppressLint("BatteryLife")
    @PluginMethod
    public void stayAwake(PluginCall call) {
        if (!unlimited()) {
            getContext().startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }

    private boolean unlimited() {
        return getContext().getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getContext().getPackageName());
    }
}
