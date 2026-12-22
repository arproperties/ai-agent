package co.jnrpro.staff;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The phone was turned off and on, or this app got a new version: either one ends the location, so it is looked after at once. */
public class Restarted extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String what = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(what) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(what)) Watch.look(context);
    }
}
