package com.tmuxlab.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.FutureTask;

public class MainActivity extends BridgeActivity {
  // set by the page: true while a terminal is open and the "volume buttons scroll" setting is on
  private volatile boolean volumeScroll = false;

  // the native bridge answers the app's own page only (http://localhost, no port)
  private boolean onAppPage() {
    String url = getBridge().getWebView().getUrl();
    Uri u = Uri.parse(url == null ? "" : url);
    return "http".equals(u.getScheme()) && "localhost".equals(u.getHost()) && u.getPort() == -1;
  }

  // bridge calls arrive on their own thread, and the WebView can only be asked on the UI thread
  private boolean fromApp() {
    FutureTask<Boolean> t = new FutureTask<>(this::onAppPage);
    runOnUiThread(t);
    try { return t.get(); } catch (Exception e) { return false; }
  }

  private boolean mayNotify() { return Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED; }

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    getBridge().getWebView().addJavascriptInterface(new Object() {
      @JavascriptInterface
      public void setVolumeScroll(boolean on) { if (fromApp()) volumeScroll = on; }

      // 1 = allowed, 0 = not asked yet / refused. Asking opens the system dialog (Android 13+).
      @JavascriptInterface
      public boolean canNotify() { return fromApp() && mayNotify(); }

      @JavascriptInterface
      public void askNotify() { if (fromApp() && !mayNotify()) runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 7)); }

      @JavascriptInterface
      public void notify(String title, String body, String tag) {
        if (!fromApp() || !mayNotify()) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel("agents", "Agents", NotificationManager.IMPORTANCE_HIGH));
        PendingIntent open = PendingIntent.getActivity(MainActivity.this, 0, new Intent(MainActivity.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(MainActivity.this, "agents") : new Notification.Builder(MainActivity.this);
        nm.notify(tag, 1, b.setSmallIcon(getApplicationInfo().icon).setContentTitle(title).setContentText(body).setContentIntent(open).setAutoCancel(true).build());
      }
    }, "TmuxlabNative");
  }

  @Override
  public boolean dispatchKeyEvent(KeyEvent e) {
    int k = e.getKeyCode();
    if (volumeScroll && onAppPage() && (k == KeyEvent.KEYCODE_VOLUME_UP || k == KeyEvent.KEYCODE_VOLUME_DOWN)) {
      if (e.getAction() == KeyEvent.ACTION_DOWN) { // holding the button repeats
        final String dir = k == KeyEvent.KEYCODE_VOLUME_UP ? "up" : "down";
        getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript("window.tlVolume&&window.tlVolume('" + dir + "')", null));
      }
      return true; // no volume change
    }
    return super.dispatchKeyEvent(e);
  }
}
