package co.jnrpro.staff;

import android.Manifest;
import android.app.ActivityManager;
import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import com.capgo.capacitor_background_geolocation.BackgroundGeolocationService;

/**
 * Android ends an app for reasons of its own: an update, too little memory, another app that takes it along. The location
 * then has to come back with nobody there. Android starts it again by itself (PhonePlugin.keep); this looks whether it did,
 * every quarter of an hour and after the phone was off. A phone that does not allow the location "all the time" lets only an
 * open app start it, so then a notice asks for that.
 */
public class Watch extends JobService {

    private static final String TAG = "Watch";
    private static final String OFF = "off";
    private static final int ID = 1;
    private static final long EVERY = 15 * 60_000L;

    /** The app was opened since it last started: its location then goes on, whatever the phone allows. */
    static boolean opened;
    /** The page is on the screen, and says itself what is wrong. */
    static boolean visible;

    static void begin(Context c) {
        c.getSystemService(NotificationManager.class).cancel(OFF, 1);
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(ID) == null) jobs.schedule(new JobInfo.Builder(ID, new ComponentName(c, Watch.class)).setPeriodic(EVERY).setPersisted(true).build());
    }

    static void end(Context c) {
        c.getSystemService(JobScheduler.class).cancel(ID);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        look(this);
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }

    static void look(Context c) {
        if (!JobBell.known(c) || visible || following(c)) return;
        if (always(c) && begun(c)) {
            try {
                // The words are for a location that has not begun after all: Android wants a line on the screen either way.
                c.startForegroundService(new Intent(c, BackgroundGeolocationService.class).putExtra("notificationTitle", "JNRPro"));
                return;
            } catch (RuntimeException e) {
                Log.w(TAG, "The phone does not let it start by itself: " + e.getMessage());
            }
        }
        for (StatusBarNotification n : c.getSystemService(NotificationManager.class).getActiveNotifications()) if (OFF.equals(n.getTag())) return;
        JobBell.show(c, "JNRPro", JobBell.stopped(c), "/", OFF, false);
    }

    @SuppressWarnings("deprecation") // for an app's own services it still answers
    private static boolean following(Context c) {
        for (ActivityManager.RunningServiceInfo s : c.getSystemService(ActivityManager.class).getRunningServices(Integer.MAX_VALUE)) {
            if (s.foreground && BackgroundGeolocationService.class.getName().equals(s.service.getClassName())) return opened || always(c);
        }
        return false;
    }

    private static boolean always(Context c) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || c.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** What @capgo/background-geolocation keeps for a start without the page (its LocationStore). */
    private static boolean begun(Context c) {
        return c.getSharedPreferences("CapgoBackgroundGeolocationWatcher", Context.MODE_PRIVATE).getBoolean("enabled", false);
    }
}
