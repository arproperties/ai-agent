// node precise.mjs, after npm ci: makes the location library as exact as a phone can be, and kinder to its battery.
//
//   - Android mixes satellites, Wi-Fi and motion into one place, which is right within a few meters outdoors and far better than
//     the cell towers indoors. The library (@capgo/background-geolocation 9.0.1) asks the bare satellites only; here it asks for the mix, where
//     the phone has it (Android 12 on). If that stays silent, it goes back to the satellites by itself.
//   - The server says in each answer in how many seconds it wants to hear again ({ every }, server/phoneApp.js): often while somebody
//     drives or the map is open, seldom while they stay, hardly ever outside working hours.
//
// Every piece has to be found exactly once: when a new version of the library changes one, this stops, and the build with it.
import { readFileSync, writeFileSync } from 'node:fs';

const DIR = new URL('node_modules/@capgo/background-geolocation/android/src/main/java/com/capgo/capacitor_background_geolocation/', import.meta.url);
const MARK = '// made exact by phone/precise.mjs\n';
function change(file, pairs) {
  const at = new URL(file, DIR);
  let s = readFileSync(at, 'utf8').replace(/\r\n/g, '\n');
  if (s.startsWith(MARK)) return;
  for (const [a, b] of pairs) {
    if (s.split(a).length !== 2) throw new Error(`${file}: found ${s.split(a).length - 1} times, not once: ${a.slice(0, 80)}`);
    s = s.replace(a, () => b);
  }
  writeFileSync(at, MARK + s);
  console.log(`${file}: ${pairs.length} changes`);
}

change('LocationStore.java', [
  ['import java.io.IOException;\n', 'import java.io.IOException;\nimport java.io.InputStream;\n'],
  // A place that comes a second early is not one too many.
  ['locationTimeMs - lastPostTime < minIntervalMs)', 'locationTimeMs - lastPostTime < (minIntervalMs * 4) / 5)'],
  ['            markPosted(context, locationTimeMs);\n', '            markPosted(context, locationTimeMs);\n            keepPace(context, connection);\n'],
  ['    static String headersToJson(', `    // { "every": seconds } in the server's answer: how soon it wants to hear from this phone again.
    private static void keepPace(Context context, HttpURLConnection connection) {
        try (InputStream in = connection.getInputStream()) {
            byte[] answer = new byte[2048];
            int length = 0;
            int read;
            while (length < answer.length && (read = in.read(answer, length, answer.length - length)) > 0) {
                length += read;
            }
            long every = new JSONObject(new String(answer, 0, length, StandardCharsets.UTF_8)).optLong("every", 0L);
            if (every >= 3 && every <= 900 && isEnabled(context)) {
                prefs(context).edit().putLong(KEY_MIN_INTERVAL_MS, every * 1000L).apply();
            }
        } catch (IOException | JSONException | RuntimeException ignore) {
            // It goes on as often as before.
        }
    }

    static String headersToJson(`],
]);

change('BackgroundGeolocationService.java', [
  ['import android.location.LocationManager;\n', 'import android.location.LocationManager;\nimport android.location.LocationRequest;\n'],
  ['    private volatile boolean networkFallbackEnabled = false;\n', `    private volatile boolean networkFallbackEnabled = false;

    // The phone's mix of satellites, Wi-Fi and motion said nothing for a while: the bare satellites are asked instead.
    private boolean mixIsSilent = false;
`],
  ['        Logger.debug("Location watchdog timed out, restarting updates");\n', '        Logger.debug("Location watchdog timed out, restarting updates");\n        mixIsSilent = !mixIsSilent;\n'],
  ['watchdogHandler.postDelayed(watchdogRunnable, 60000);', 'watchdogHandler.postDelayed(watchdogRunnable, Math.max(60000L, locationIntervalMs() * 3));'],
  ['SystemClock.elapsedRealtime() - lastGpsFixAtMs < NETWORK_FALLBACK_GRACE_MS;', 'SystemClock.elapsedRealtime() - lastGpsFixAtMs < Math.max(NETWORK_FALLBACK_GRACE_MS, (locationIntervalMs() * 5) / 2);'],
  ['                return;\n            }\n        }\n        startWatchdog();\n', `                return;
            }
        } else if (!location.hasAccuracy() || location.getAccuracy() > NETWORK_FIX_MAX_ACCURACY_M) {
            return; // too vague, whoever says it: the watchdog goes on waiting for a better one
        }
        startWatchdog();
`],
  ['                LocationStore.sendLocation(context, payload, logId);\n', '                LocationStore.sendLocation(context, payload, logId);\n                watchdogHandler.post(this::keepPace);\n'],
  ['            obj.put("source", "native");\n', '            obj.put("source", "native");\n            obj.put("by", location.getProvider());\n'],
  ['    private void requestLocationUpdates() {\n', `    // The server asked to hear from this phone more often, or less (LocationStore.keepPace).
    private void keepPace() {
        Context context = getApplicationContext();
        long every = LocationStore.getMinIntervalMs(context);
        if (every <= 0 || every == currentMinIntervalMs || client == null || locationCallback == null || !LocationStore.isEnabled(context)) {
            return;
        }
        currentMinIntervalMs = every;
        client.removeUpdates(locationCallback);
        requestLocationUpdates();
        startWatchdog();
    }

    // True when the phone's own mix of satellites, Wi-Fi and motion was asked.
    private boolean askTheMix() {
        if (!networkFallbackEnabled || mixIsSilent || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return false;
        }
        try {
            if (!client.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
                return false;
            }
            LocationRequest request = new LocationRequest.Builder(locationIntervalMs())
                .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
                .setMinUpdateIntervalMillis((locationIntervalMs() * 4) / 5)
                .setMinUpdateDistanceMeters(currentDistanceFilter)
                .build();
            client.requestLocationUpdates(LocationManager.FUSED_PROVIDER, request, getMainExecutor(), locationCallback);
            return true;
        } catch (SecurityException | IllegalArgumentException e) {
            return false;
        }
    }

    private void requestLocationUpdates() {
        if (askTheMix()) {
            return;
        }
`],
]);
