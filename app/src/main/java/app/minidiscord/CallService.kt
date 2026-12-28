package app.minidiscord

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

class CallService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Room.init(application)
        when (intent?.action) {
            SHARE -> {
                val data: Intent? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(DATA, Intent::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra(DATA)
                if (data != null && show(true)) Room.startCapture(data)
            }
            STOP_SHARE -> {
                Room.stopShare()
                show(false)
            }
            MIC -> Room.toggleMic()
            AUDIO -> Room.toggleDeafen()
            LEAVE -> Room.leave()
            REFRESH -> update()
            else -> show(Room.sharing)
        }
        return START_NOT_STICKY
    }

    private fun show(sharing: Boolean): Boolean {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("call", "Chamada", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = build(sharing).build()
        return try {
            if (Build.VERSION.SDK_INT < 29) startForeground(1, notification)
            else {
                var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                if (Build.VERSION.SDK_INT >= 30 && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                }
                if (sharing) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                startForeground(1, notification, type)
            }
            running = true
            true
        } catch (error: Exception) {
            Room.toast("O Android não permitiu manter a chamada em segundo plano.")
            false
        }
    }

    private fun action(code: Int, name: String, label: String): Notification.Action {
        val intent = PendingIntent.getService(this, code, Intent(this, CallService::class.java).setAction(name), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Action.Builder(null, label, intent).build()
    }

    private fun build(sharing: Boolean): Notification.Builder {
        val manager = getSystemService(NotificationManager::class.java)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val repost = PendingIntent.getService(this, 2, Intent(this, CallService::class.java).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE)
        if (sharing) {
            manager.notify(2, Notification.Builder(this, "call")
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Sua tela está sendo transmitida")
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .addAction(action(1, STOP_SHARE, "Parar transmissão"))
                .build())
        } else manager.cancel(2)
        val builder = Notification.Builder(this, "call")
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(if (sharing) "Transmitindo a tela" else "Você está na chamada")
            .setContentIntent(open)
            .setDeleteIntent(repost)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(action(3, MIC, if (Room.micMuted) "Ligar mic" else "Silenciar"))
            .addAction(action(4, AUDIO, if (Room.deafened) "Ligar som" else "Mutar som"))
        if (Build.VERSION.SDK_INT >= 31) {
            val leave = PendingIntent.getService(this, 5, Intent(this, CallService::class.java).setAction(LEAVE), PendingIntent.FLAG_IMMUTABLE)
            val caller = android.app.Person.Builder().setName("Mini Discord").setImportant(true).build()
            builder.setStyle(Notification.CallStyle.forOngoingCall(caller, leave)).setCategory(Notification.CATEGORY_CALL)
        } else builder.addAction(action(5, LEAVE, "Sair"))
        return builder
    }

    private fun update() {
        if (running) getSystemService(NotificationManager::class.java).notify(1, build(Room.sharing).build())
        else stopSelf()
    }

    override fun onDestroy() {
        running = false
        getSystemService(NotificationManager::class.java).cancel(2)
    }

    companion object {
        @Volatile private var running = false
        private const val MIC = "mic"
        private const val AUDIO = "audio"
        private const val LEAVE = "leave"
        private const val REFRESH = "refresh"

        fun refresh(context: Context) {
            if (!running) return
            try { context.startService(intent(context).setAction(REFRESH)) } catch (error: Exception) { }
        }

        private const val SHARE = "share"
        private const val STOP_SHARE = "stop_share"
        private const val DATA = "data"

        private fun intent(context: Context) = Intent(context, CallService::class.java)

        fun start(context: Context) {
            try { context.startForegroundService(intent(context)) } catch (error: Exception) { }
        }

        fun share(context: Context, permission: Intent) {
            context.startForegroundService(intent(context).setAction(SHARE).putExtra(DATA, permission))
        }

        fun stop(context: Context) {
            context.stopService(intent(context))
        }
    }
}
