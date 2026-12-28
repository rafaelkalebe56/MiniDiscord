package app.minidiscord

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Process
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ArrayBlockingQueue
import kotlin.concurrent.thread

object ScreenAudio {
    @Volatile var active = false
        private set
    private var record: AudioRecord? = null
    private var reader: Thread? = null
    private val queue = ArrayBlockingQueue<ShortArray>(8)

    @SuppressLint("MissingPermission")
    fun start(projection: MediaProjection) {
        if (Build.VERSION.SDK_INT < 29) return
        stop()
        try {
            val config = AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .excludeUid(Process.myUid())
                .build()
            val format = AudioFormat.Builder().setSampleRate(48000).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
            val input = AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(19200)
                .setAudioPlaybackCaptureConfig(config).build()
            input.startRecording()
            record = input
            active = true
            reader = thread {
                val chunk = ShortArray(480)
                while (active) {
                    if (input.read(chunk, 0, 480) != 480) break
                    if (!queue.offer(chunk.copyOf())) {
                        queue.poll()
                        queue.offer(chunk.copyOf())
                    }
                }
            }
        } catch (error: Exception) {
            active = false
        }
    }

    fun mix(buffer: ByteBuffer, silenceMic: Boolean) {
        val samples = buffer.duplicate().order(ByteOrder.nativeOrder())
        val count = buffer.capacity() / 2
        var chunk: ShortArray? = null
        for (i in 0 until count) {
            if (i % 480 == 0) chunk = queue.poll()
            val voice = if (silenceMic) 0 else samples.getShort(i * 2).toInt()
            val system = chunk?.get(i % 480)?.toInt() ?: 0
            samples.putShort(i * 2, (voice + system).coerceIn(-32768, 32767).toShort())
        }
    }

    fun stop() {
        active = false
        runCatching { record?.stop() }
        reader?.join(500)
        record?.release()
        record = null
        reader = null
        queue.clear()
    }
}
