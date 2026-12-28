package app.minidiscord

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.random.Random

object Sounds {
    private const val RATE = 44100
    private val main = Handler(Looper.getMainLooper())
    private var arrival: AudioTrack? = null

    private class Note(val from: Double, val at: Double, val length: Double, val volume: Double, val shape: Char = 's', val to: Double = from)

    private fun tones(notes: List<Note>): ShortArray {
        val out = FloatArray((notes.maxOf { it.at + it.length } * RATE).toInt() + 1)
        for (note in notes) {
            var phase = 0.0
            val start = (note.at * RATE).toInt()
            val count = (note.length * RATE).toInt()
            for (i in 0 until count) {
                val t = i.toDouble() / count
                phase += note.from * (note.to / note.from).pow(t) / RATE
                val x = phase % 1.0
                val wave = when (note.shape) {
                    't' -> 4 * abs(x - 0.5) - 1
                    'w' -> 2 * x - 1
                    'q' -> if (x < 0.5) 1.0 else -1.0
                    else -> sin(2 * PI * x)
                }
                val envelope = min(1.0, i / (0.02 * RATE)) * (1 - t).pow(1.5)
                out[start + i] += (wave * envelope * note.volume).toFloat()
            }
        }
        return ShortArray(out.size) { (out[it].coerceIn(-1f, 1f) * 32767).toInt().toShort() }
    }

    private fun portalSound(): ShortArray {
        val notes = mutableListOf(
            Note(60.0, 0.0, 2.0, 0.16, 'w', 900.0), Note(90.0, 0.0, 2.0, 0.1, 'q', 1350.0), Note(130.0, 2.0, 1.6, 0.6, 's', 30.0),
        )
        listOf(523.0, 659.0, 784.0, 988.0, 1175.0, 1568.0).forEachIndexed { i, f ->
            notes += Note(f, 2.2 + i * 0.12, 2.0, 0.09, 't')
            notes += Note(f * 2, 2.9 + i * 0.12, 0.8, 0.04)
        }
        val out = tones(notes)
        var low = 0.0
        for (i in 0 until min(out.size, (3.2 * RATE).toInt())) {
            val t = i.toDouble() / RATE
            val level = if (t < 2) (t / 2).pow(3) * 0.3 else 0.4 * (1 - (t - 2) / 1.2).pow(2)
            val cut = if (t < 2) 0.01 + 0.6 * (t / 2).pow(3) else 0.35 * (1 - (t - 2) / 1.2).pow(2) + 0.01
            low += cut * (Random.nextDouble(-1.0, 1.0) - low)
            out[i] = (out[i] + low * level * 32767).toInt().coerceIn(-32768, 32767).toShort()
        }
        return out
    }

    private fun play(samples: ShortArray): AudioTrack? = try {
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(samples.size * 2)
            .build()
        track.write(samples, 0, samples.size)
        track.play()
        track
    } catch (error: RuntimeException) {
        null
    }

    private fun short(samples: ShortArray) {
        val track = play(samples) ?: return
        main.postDelayed({ track.release() }, samples.size * 1000L / RATE + 200)
    }

    fun event(kind: String, muted: Boolean = false) {
        if (Room.deafened && kind != "audio") return
        fun n(f: Int, at: Double, length: Double, shape: Char = 's') = Note(f.toDouble(), at, length + 0.08, 0.14, shape)
        val notes = when (kind) {
            "join" -> listOf(n(660, 0.0, .22), n(880, .13, .28))
            "leave" -> listOf(n(520, 0.0, .22), n(390, .13, .3))
            "shareOn" -> listOf(n(523, 0.0, .22), n(659, .12, .22), n(784, .24, .32))
            "shareOff" -> listOf(n(784, 0.0, .2), n(587, .12, .22), n(440, .24, .32))
            "mic" -> if (muted) listOf(n(520, 0.0, .2, 't'), n(390, .14, .25)) else listOf(n(440, 0.0, .2), n(587, .13, .25, 't'), n(740, .26, .3))
            "audio" -> if (muted) listOf(n(440, 0.0, .2, 't'), n(330, .14, .27)) else listOf(n(392, 0.0, .2), n(494, .13, .25, 't'), n(659, .26, .32))
            "message" -> listOf(n(1320, 0.0, .08))
            else -> return
        }
        short(tones(notes))
    }

    fun portal() {
        stopPortal()
        if (Room.deafened) return
        thread {
            val samples = portalSound()
            main.post { if (Room.arrival.isNotEmpty()) arrival = play(samples) }
        }
    }

    fun stopPortal() {
        arrival?.release()
        arrival = null
    }
}
