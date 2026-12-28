package app.minidiscord

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.*
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread

object Voice {
    var recording by mutableStateOf(false)
        private set
    var playing by mutableStateOf("")
        private set
    var elapsed by mutableStateOf(0)
        private set
    var progress by mutableStateOf(0f)
        private set
    var paused by mutableStateOf(false)
        private set
    var levels by mutableStateOf(List(36) { 0.05f })
        private set
    @Volatile private var level = 0f
    @Volatile private var capturing = false
    @Volatile private var samples = 0L
    @Volatile private var failed = false
    private var worker: Thread? = null
    private var player: MediaPlayer? = null
    private val main = Handler(Looper.getMainLooper())
    private val file get() = File(Room.app.cacheDir, "recording.m4a")

    private val tick = object : Runnable {
        override fun run() {
            if (recording) {
                elapsed = (samples / 48000).toInt()
                if (!paused) levels = levels.drop(1) + level.coerceIn(0.05f, 1f)
            }
            player?.let { if (it.duration > 0) progress = it.currentPosition.toFloat() / it.duration }
            if (recording || player != null) main.postDelayed(this, 100)
        }
    }

    fun record() {
        if (recording) return
        stopPlayer()
        Room.rtc.micTrack?.setEnabled(false)
        samples = 0
        elapsed = 0
        failed = false
        paused = false
        levels = List(36) { 0.05f }
        capturing = true
        recording = true
        val target = file
        worker = thread {
            try {
                capture(target)
            } catch (error: Exception) {
                failed = true
                main.post {
                    finish()
                    Room.toast("Não foi possível gravar o áudio.")
                }
            }
        }
        Room.typing(false, true)
        main.post(tick)
    }

    @SuppressLint("MissingPermission")
    private fun capture(target: File) {
        val minimum = AudioRecord.getMinBufferSize(48000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val input = AudioRecord(
            MediaRecorder.AudioSource.MIC, 48000, AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, 9600),
        )
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 48000, 1).apply {
            setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            setInteger(MediaFormat.KEY_BIT_RATE, 64_000)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 4096)
        }
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
        val muxer = MediaMuxer(target.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        val denoiser = Denoiser()
        val frame = ByteBuffer.allocateDirect(960).order(ByteOrder.nativeOrder())
        val info = MediaCodec.BufferInfo()
        var track = -1
        var ended = false
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            input.startRecording()
            while (!ended) {
                val slot = codec.dequeueInputBuffer(10_000)
                if (slot >= 0) {
                    val time = samples * 1_000_000 / 48000
                    frame.clear()
                    val count = if (capturing && samples < 48000 * 60) input.read(frame, 960) else 0
                    if (count > 0) {
                        if (Denoiser.enabled) denoiser.process(frame, count)
                        var peak = 0
                        for (i in 0 until count / 2) peak = maxOf(peak, kotlin.math.abs(frame.getShort(i * 2).toInt()))
                        level = peak / 12000f
                        if (paused) {
                            codec.queueInputBuffer(slot, 0, 0, time, 0)
                            continue
                        }
                        frame.position(0).limit(count)
                        codec.getInputBuffer(slot)!!.put(frame)
                        codec.queueInputBuffer(slot, 0, count, time, 0)
                        samples += count / 2
                    } else {
                        codec.queueInputBuffer(slot, 0, 0, time, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    }
                }
                var output = codec.dequeueOutputBuffer(info, 10_000)
                while (output != MediaCodec.INFO_TRY_AGAIN_LATER) {
                    if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        track = muxer.addTrack(codec.outputFormat)
                        muxer.start()
                    } else if (output >= 0) {
                        if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && track >= 0) {
                            muxer.writeSampleData(track, codec.getOutputBuffer(output)!!, info)
                        }
                        codec.releaseOutputBuffer(output, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                            ended = true
                            break
                        }
                    }
                    output = codec.dequeueOutputBuffer(info, 0)
                }
            }
            muxer.stop()
        } finally {
            input.release()
            codec.release()
            muxer.release()
            denoiser.close()
        }
    }

    fun stop(send: Boolean) {
        if (!recording) return
        capturing = false
        worker?.join(2000)
        val seconds = minOf(60.0, samples / 48000.0)
        val saved = !failed && worker?.isAlive == false
        finish()
        if (send && saved && seconds >= 0.5) Room.sendAudio(file.readBytes(), seconds)
    }

    private fun finish() {
        capturing = false
        recording = false
        Room.syncMic()
        Room.typing(false, false)
    }

    fun toggle(messageId: String) {
        if (playing == messageId) return stopPlayer()
        stopPlayer()
        playing = messageId
        Room.launch {
            val data = Api.bytes("/api/audio/$messageId")
            if (playing != messageId) return@launch
            try {
                val audio = File(Room.app.cacheDir, "playing")
                audio.writeBytes(data)
                val next = MediaPlayer()
                player = next
                next.setDataSource(audio.absolutePath)
                next.setOnCompletionListener { stopPlayer() }
                next.prepare()
                next.start()
                main.post(tick)
            } catch (error: Exception) {
                stopPlayer()
                Room.toast("Não foi possível tocar o áudio.")
            }
        }
    }

    fun togglePause() {
        paused = !paused
    }

    fun seek(fraction: Float) {
        player?.let { it.seekTo((it.duration * fraction.coerceIn(0f, 1f)).toInt()) }
    }

    fun stopIf(messageId: String) {
        if (playing == messageId) stopPlayer()
    }

    private fun stopPlayer() {
        player?.release()
        player = null
        playing = ""
        progress = 0f
    }

    fun stopAll() {
        stop(false)
        stopPlayer()
    }
}
