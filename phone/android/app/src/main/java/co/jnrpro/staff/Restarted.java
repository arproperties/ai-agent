package co.jnrpro.staff;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The phone was turned off and on. Android lets the location start again only from the app itself, so it asks to be opened. */
public class Restarted extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) || !JobBell.known(context)) return;
        String words = context.getSharedPreferences("jobbell", Context.MODE_PRIVATE).getString("restarted", "Your phone was restarted. Tap here to turn your work location on again.");
        JobBell.show(context, "JNRPro", words, "/", "restarted", false);
    }
}
