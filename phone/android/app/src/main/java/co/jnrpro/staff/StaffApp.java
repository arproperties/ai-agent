package co.jnrpro.staff;

import android.app.Application;
import android.os.Handler;
import android.os.Looper;

/** Android may end the app and start it again without its window, to go on with the location. The bell goes on with it. */
public class StaffApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        JobBell.wake(this);
        // By then the location is back, or it is not coming back by itself.
        new Handler(Looper.getMainLooper()).postDelayed(
            () -> {
                if (!Watch.opened) Watch.look(this);
            },
            20_000
        );
    }
}
