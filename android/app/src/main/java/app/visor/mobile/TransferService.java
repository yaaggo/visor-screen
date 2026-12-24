package app.visor.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

// Mantem o app vivo, com uma notificacao de andamento, enquanto arquivos passam entre o celular e o PC.
public class TransferService extends Service {
    static final String CHANNEL = "arquivos";
    static final int ID = 41;
    static volatile boolean running = false;
    static volatile int count = 0, percent = 0;
    PowerManager.WakeLock lock;

    static void show(Context context, int files, int done) {
        count = files; percent = done;
        if (running) { context.getSystemService(NotificationManager.class).notify(ID, build(context)); return; }
        try {
            Intent i = new Intent(context, TransferService.class);
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i); else context.startService(i);
            running = true;
        } catch (Exception e) { /* em segundo plano o Android recusa: segue sem a notificacao */ }
    }

    static void stop(Context context) {
        if (!running) return;
        running = false;
        // Parar antes do onStartCommand derrubaria o app (startForeground obrigatorio): o proprio servico confere.
        try { context.startService(new Intent(context, TransferService.class).setAction("stop")); }
        catch (Exception e) { context.stopService(new Intent(context, TransferService.class)); }
    }

    static Notification build(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Arquivos", NotificationManager.IMPORTANCE_LOW);
            context.getSystemService(NotificationManager.class).createNotificationChannel(c);
        }
        PendingIntent open = PendingIntent.getActivity(context, 0,
            new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(count == 1 ? "1 arquivo" : count + " arquivos")
            .setContentText(percent + "%")
            .setProgress(100, percent, false)
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open).build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ServiceCompat.startForeground(this, ID, build(this), Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : 0);
        if (!running || (intent != null && "stop".equals(intent.getAction()))) { quit(); return START_NOT_STICKY; }
        if (lock == null) {
            lock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "visor:arquivos");
            lock.acquire(60 * 60 * 1000L);
        }
        return START_NOT_STICKY;
    }

    void quit() {
        running = false;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    // Android 15: limite diario deste tipo de servico.
    @Override
    public void onTimeout(int startId, int type) { quit(); }

    @Override
    public void onDestroy() {
        running = false;
        if (lock != null && lock.isHeld()) lock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
