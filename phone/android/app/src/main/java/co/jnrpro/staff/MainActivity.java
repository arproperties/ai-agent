package co.jnrpro.staff;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.CookieManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

/** The app is jnrpro.co in a window of its own. A tapped notice opens the page it is about. */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Watch.opened = true;
        registerPlugin(PhonePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (savedInstanceState == null) open(getIntent());
    }

    @Override
    public void onStart() {
        super.onStart();
        Watch.visible = true;
    }

    /** Android may end the app while somebody is in its settings: the sign-in is then on the phone already, not half a minute later. */
    @Override
    public void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    public void onStop() {
        super.onStop();
        Watch.visible = false;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        open(intent);
    }

    private void open(Intent intent) {
        String path = intent == null ? null : intent.getStringExtra(JobBell.EXTRA_PATH);
        // Only a page of this site: "//elsewhere" would be another one.
        if (path == null || !path.startsWith("/") || path.startsWith("//") || getBridge() == null) return;
        String site = getBridge().getServerUrl();
        if (site != null) getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(site + path));
    }
}
