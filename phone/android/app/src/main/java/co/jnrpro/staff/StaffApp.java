package co.jnrpro.staff;

import android.app.Application;

/** Android may end the app and start it again without its window, to go on with the location. The bell goes on with it. */
public class StaffApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        JobBell.wake(this);
    }
}
