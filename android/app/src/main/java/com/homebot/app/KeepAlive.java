package com.homebot.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps the app's process, and so its page connections, alive in the background until the app is closed. */
public class KeepAlive extends Service {
    static final String DISCONNECT = "disconnect";
    static volatile boolean running;

    @Override
    public void onCreate() { super.onCreate(); running = true; }

    @Override
    public void onDestroy() { running = false; super.onDestroy(); }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("homebot-connected", "Connection", NotificationManager.IMPORTANCE_LOW));
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        Intent off = new Intent(this, MainActivity.class).putExtra(DISCONNECT, true).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int immutable = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        Notification note = new Notification.Builder(this, "homebot-connected")
                .setSmallIcon(R.drawable.notice)
                .setContentTitle("Homebot is connected")
                .setContentText("Tap to open. Swipe Homebot away to disconnect.")
                .setOngoing(true)
                .setContentIntent(PendingIntent.getActivity(this, 0, open, immutable))
                .addAction(new Notification.Action.Builder(null, "Disconnect", PendingIntent.getActivity(this, 1, off, immutable)).build())
                .build();
        // specialUse, not dataSync: Android 15 stops a dataSync service after 6 hours
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, note);
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent root) { stopSelf(); }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
