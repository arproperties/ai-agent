package co.jnrpro.staff;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.location.LocationManager;
import android.provider.Settings;
import android.util.Log;
import android.view.Window;
import androidx.core.location.LocationManagerCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.capgo.capacitor_background_geolocation.BackgroundGeolocationService;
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
        JobBell.begin(getContext(), url, key, call.getString("stopped"), call.getString("signIn"), call.getString("jobs"), call.getString("notices"));
        call.resolve();
    }

    /**
     * The location began. Its service said to Android that it need not come back, because at that moment it did not know yet
     * that it may go on without this page; told once more, it says that it has to.
     */
    @PluginMethod
    public void keep(PluginCall call) {
        try {
            getContext().startService(new Intent(getContext(), BackgroundGeolocationService.class));
        } catch (RuntimeException e) {
            Log.w("Phone", "Not now: " + e.getMessage());
        }
        Watch.begin(getContext());
        call.resolve();
    }

    @PluginMethod
    public void end(PluginCall call) {
        JobBell.end(getContext());
        call.resolve();
    }

    /** The strips above and under the page take the page's own colour: { ground: "#rrggbb", light }. */
    @PluginMethod
    public void look(PluginCall call) {
        int ground;
        try {
            ground = Color.parseColor(call.getString("ground", ""));
        } catch (RuntimeException e) {
            call.reject("No such colour");
            return;
        }
        boolean light = Boolean.TRUE.equals(call.getBoolean("light", true));
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            window.setBackgroundDrawable(new ColorDrawable(ground));
            WindowInsetsControllerCompat signs = WindowCompat.getInsetsController(window, window.getDecorView());
            signs.setAppearanceLightStatusBars(light);
            signs.setAppearanceLightNavigationBars(light);
            call.resolve();
        });
    }

    /** Whether the location of the whole phone is switched on, and whether this app may have only a rough place. */
    @PluginMethod
    public void place(PluginCall call) {
        JSObject out = new JSObject();
        out.put("on", LocationManagerCompat.isLocationEnabled(getContext().getSystemService(LocationManager.class)));
        out.put("rough", may(Manifest.permission.ACCESS_COARSE_LOCATION) && !may(Manifest.permission.ACCESS_FINE_LOCATION));
        call.resolve(out);
    }

    private boolean may(String permission) {
        return getContext().checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    /** The phone's own page with that switch. */
    @PluginMethod
    public void openPlaceSwitch(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("This phone has no such page");
        }
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject out = new JSObject();
        out.put("build", BuildConfig.VERSION_CODE);
        out.put("version", BuildConfig.VERSION_NAME);
        call.resolve(out);
    }
}
