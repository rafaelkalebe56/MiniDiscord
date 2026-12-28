package app.minidiscord

import java.nio.ByteBuffer

class Denoiser {
    private var handle = 0L
    private var gain = 0f
    private var hold = 0

    private external fun create(): Long
    private external fun run(handle: Long, buffer: ByteBuffer, offset: Int): Float
    private external fun destroy(handle: Long)

    init {
        if (available) handle = create()
    }

    fun process(buffer: ByteBuffer, bytes: Int) {
        if (handle == 0L || !buffer.isDirect) return
        val samples = buffer.duplicate().order(java.nio.ByteOrder.nativeOrder())
        var frame = 0
        while ((frame + 1) * 960 <= bytes) {
            val level = run(handle, buffer, frame * 480)
            if (level > 0.0040f) hold = 40
            else if (level < 0.0018f && hold > 0) hold--
            val target = if (hold > 0) 1f else 0f
            val step = (target - gain) / 480f
            for (i in 0 until 480) {
                val at = (frame * 480 + i) * 2
                gain += step
                samples.putShort(at, (samples.getShort(at) * gain).toInt().toShort())
            }
            frame++
        }
    }

    fun close() {
        if (handle != 0L) destroy(handle)
        handle = 0L
    }

    companion object {
        val available = try {
            System.loadLibrary("denoise")
            true
        } catch (error: UnsatisfiedLinkError) {
            false
        }

        @Volatile var enabled = true
    }
}
