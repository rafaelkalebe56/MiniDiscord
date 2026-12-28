package app.minidiscord

import android.media.AudioFormat
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjection
import org.json.JSONObject
import org.webrtc.*
import org.webrtc.audio.JavaAudioDeviceModule
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine

class Peer(val userId: String, val polite: Boolean) {
    lateinit var connection: PeerConnection
    val lock = kotlinx.coroutines.sync.Mutex()
    var screenSender: RtpSender? = null
    var ignoreOffer = false
    var closed = false
    val pending = mutableListOf<IceCandidate>()
}

class Rtc(private val context: Context) {
    val egl: EglBase = EglBase.create()
    private val denoiser = Denoiser()
    private val prefs = context.getSharedPreferences("audio", Context.MODE_PRIVATE)
    private val factory: PeerConnectionFactory
    private var audioSource: AudioSource? = null
    var micTrack: AudioTrack? = null
        private set

    private var capturer: ScreenCapturerAndroid? = null
    private var helper: SurfaceTextureHelper? = null
    private var videoSource: VideoSource? = null
    var screenTrack: VideoTrack? = null
        private set

    var iceServers: List<PeerConnection.IceServer> =
        listOf(PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer())

    fun setDenoise(on: Boolean) {
        Denoiser.enabled = on
        prefs.edit().putBoolean("denoise", on).apply()
    }

    init {
        Denoiser.enabled = prefs.getBoolean("denoise", true)
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions()
        )
        val device = JavaAudioDeviceModule.builder(context)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(!Denoiser.available)
            .setSampleRate(48000)
            .setAudioRecordDataCallback { format, channels, rate, buffer ->
                if (format == AudioFormat.ENCODING_PCM_16BIT && channels == 1 && rate == 48000) {
                    if (Denoiser.enabled) denoiser.process(buffer, buffer.capacity())
                    if (ScreenAudio.active) ScreenAudio.mix(buffer, Room.micMuted)
                }
            }
            .createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(device)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
        device.release()
    }

    fun startMic() {
        if (micTrack != null) return
        val constraints = MediaConstraints().apply {
            listOf("googEchoCancellation", "googAutoGainControl", "googHighpassFilter")
                .forEach { mandatory.add(MediaConstraints.KeyValuePair(it, "true")) }
            mandatory.add(MediaConstraints.KeyValuePair("googNoiseSuppression", (!Denoiser.available).toString()))
        }
        val source = factory.createAudioSource(constraints)
        audioSource = source
        micTrack = factory.createAudioTrack("mic", source)
    }

    fun createPeer(peer: Peer, observer: PeerConnection.Observer): Boolean {
        val config = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            enableImplicitRollback = true
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val connection = factory.createPeerConnection(config, observer) ?: return false
        peer.connection = connection
        val mic = micTrack
        if (mic != null) connection.addTrack(mic, emptyList())
        else connection.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO)
        screenTrack?.let { peer.screenSender = connection.addTrack(it, listOf("screen")) }
        return true
    }

    fun startScreen(permission: Intent, width: Int, height: Int, stopped: () -> Unit): VideoTrack {
        val screen = ScreenCapturerAndroid(permission, object : MediaProjection.Callback() {
            override fun onStop() = stopped()
        })
        val textures = SurfaceTextureHelper.create("screen", egl.eglBaseContext)
        val source = factory.createVideoSource(false)
        screen.initialize(textures, context, source.capturerObserver)
        capturer = screen
        helper = textures
        videoSource = source
        screen.startCapture(width, height, 30)
        projectionOf(screen)?.let { ScreenAudio.start(it) }
        return factory.createVideoTrack("screen", source).also { screenTrack = it }
    }

    private fun projectionOf(screen: ScreenCapturerAndroid): MediaProjection? = runCatching {
        val field = screen.javaClass.declaredFields.first { it.type == MediaProjection::class.java }
        field.isAccessible = true
        field.get(screen) as? MediaProjection
    }.getOrNull()

    fun resizeScreen(width: Int, height: Int) {
        capturer?.changeCaptureFormat(width, height, 30)
    }

    fun stopScreen() {
        ScreenAudio.stop()
        val screen = capturer ?: return
        capturer = null
        try { screen.stopCapture() } catch (error: Exception) { }
        screen.dispose()
        screenTrack?.dispose()
        screenTrack = null
        videoSource?.dispose()
        videoSource = null
        helper?.dispose()
        helper = null
    }
}

private open class SdpAdapter : SdpObserver {
    override fun onCreateSuccess(description: SessionDescription?) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {}
    override fun onSetFailure(error: String?) {}
}

suspend fun PeerConnection.setLocal(): SessionDescription = suspendCoroutine { next ->
    setLocalDescription(object : SdpAdapter() {
        override fun onSetSuccess() = next.resume(localDescription)
        override fun onSetFailure(error: String?) = next.resumeWithException(IllegalStateException(error))
    })
}

suspend fun PeerConnection.setRemote(description: SessionDescription): Unit = suspendCoroutine { next ->
    setRemoteDescription(object : SdpAdapter() {
        override fun onSetSuccess() = next.resume(Unit)
        override fun onSetFailure(error: String?) = next.resumeWithException(IllegalStateException(error))
    }, description)
}

fun SessionDescription.toJson(): JSONObject = JSONObject().put("type", type.canonicalForm()).put("sdp", description)

fun IceCandidate.toJson(): JSONObject = JSONObject()
    .put("candidate", sdp).put("sdpMid", sdpMid).put("sdpMLineIndex", sdpMLineIndex)
