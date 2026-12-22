package co.jnrpro.staff;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.util.Log;
import com.capgo.capacitor_background_geolocation.BackgroundGeolocationService;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Picks up this person's notices (server/phones.js) and shows them: a new job rings like a call, anything else makes the
 * phone's usual sound. A page inside an app has no push of its own, so the app asks, every twenty seconds. It can do that
 * with the app closed because the location keeps it alive; with the location switched off it asks only while the app is open.
 */
final class JobBell {

    static final String EXTRA_PATH = "path";
    private static final String TAG = "JobBell";
    private static final String KEPT = "jobbell";
    private static final String JOBS = "jobs";
    private static final String NOTICES = "notices";
    private static final int EVERY = 20;
    private static ScheduledExecutorService asking;

    private JobBell() {}

    private static SharedPreferences kept(Context c) {
        return c.getSharedPreferences(KEPT, Context.MODE_PRIVATE);
    }

    static boolean known(Context c) {
        return kept(c).getString("key", null) != null;
    }

    /** Signed in on this phone: remember where to ask and with what key, and the words for what it says by itself. */
    static void begin(Context c, String url, String key, String stopped, String signIn, String jobs, String notices) {
        channels(c, jobs, notices);
        kept(c).edit().putString("url", url).putString("key", key).putString("stopped", stopped).putString("signin", signIn).apply();
        wake(c);
    }

    /** Signed out: forget all of it, and take away what is still on the screen. */
    static synchronized void end(Context c) {
        kept(c).edit().clear().apply();
        if (asking != null) asking.shutdownNow();
        asking = null;
        c.getSystemService(NotificationManager.class).cancelAll();
        Watch.end(c);
    }

    static String stopped(Context c) {
        return kept(c).getString("stopped", "Your work location is off. Tap here to turn it on again.");
    }

    static synchronized void wake(Context context) {
        Context c = context.getApplicationContext();
        if (asking != null || !known(c)) return;
        asking = Executors.newSingleThreadScheduledExecutor();
        asking.scheduleWithFixedDelay(
            () -> {
                // Anything thrown here would end the asking for good.
                try {
                    ask(c);
                } catch (Exception e) {
                    Log.w(TAG, "No answer: " + e.getMessage());
                }
            },
            0,
            EVERY,
            TimeUnit.SECONDS
        );
    }

    private static void ask(Context c) throws Exception {
        SharedPreferences p = kept(c);
        String url = p.getString("url", null);
        String key = p.getString("key", null);
        if (url == null || key == null) return;
        HttpURLConnection http = (HttpURLConnection) new URL(url + "?after=" + p.getLong("after", 0)).openConnection();
        try {
            http.setConnectTimeout(15000);
            http.setReadTimeout(15000);
            http.setRequestProperty("Accept", "application/json");
            http.setRequestProperty("X-Phone-Key", key);
            int code = http.getResponseCode();
            if (code == 401) {
                signedOut(c, key);
                return;
            }
            if (code != 200) return;
            JSONArray notes = new JSONObject(read(http.getInputStream())).getJSONArray("notes");
            for (int i = 0; i < notes.length(); i++) {
                JSONObject n = notes.getJSONObject(i);
                show(c, n.optString("title"), n.optString("body"), n.optString("url", "/"), n.isNull("tag") ? "note-" + n.getLong("id") : n.getString("tag"), n.optBoolean("loud"));
                p.edit().putLong("after", n.getLong("id")).apply();
            }
        } finally {
            http.disconnect();
        }
    }

    /** The sign-in ended somewhere else (a new password, two months): stop, say so once, and stop following this phone. */
    private static void signedOut(Context c, String key) {
        SharedPreferences p = kept(c);
        if (!key.equals(p.getString("key", null))) return; // it has a new key already
        String words = p.getString("signin", "Open JNRPro and sign in again.");
        end(c);
        c.stopService(new Intent(c, BackgroundGeolocationService.class));
        show(c, "JNRPro", words, "/", "signin", false);
    }

    private static String read(InputStream in) throws Exception {
        try (InputStream from = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] some = new byte[8192];
            int n;
            while ((n = from.read(some)) > 0) out.write(some, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static void channels(Context c, String jobs, String notices) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        NotificationChannel loud = new NotificationChannel(JOBS, jobs == null ? "Jobs" : jobs, NotificationManager.IMPORTANCE_HIGH);
        loud.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        );
        loud.enableVibration(true);
        loud.setVibrationPattern(new long[] { 0, 700, 300, 700, 300, 700 });
        loud.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        m.createNotificationChannel(loud);
        m.createNotificationChannel(new NotificationChannel(NOTICES, notices == null ? "Notices" : notices, NotificationManager.IMPORTANCE_HIGH));
    }

    static void show(Context c, String title, String body, String path, String tag, boolean loud) {
        if (c.getSystemService(NotificationManager.class).getNotificationChannel(NOTICES) == null) channels(c, null, null);
        Intent open = new Intent(c, MainActivity.class).putExtra(EXTRA_PATH, path).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(c, tag.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(c, loud ? JOBS : NOTICES)
            .setSmallIcon(R.drawable.ic_bell)
            .setColor(0xFF7C3AED)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setCategory(loud ? Notification.CATEGORY_CALL : Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .build();
        c.getSystemService(NotificationManager.class).notify(tag, 1, n);
    }
}
