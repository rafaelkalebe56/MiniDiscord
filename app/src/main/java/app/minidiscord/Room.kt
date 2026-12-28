package app.minidiscord

import android.annotation.SuppressLint
import android.app.Application
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.SnapshotStateMap
import kotlinx.coroutines.*
import org.json.JSONObject
import org.webrtc.*

data class Me(val id: String, val name: String, val owner: Boolean, val hasPhoto: Boolean, val needsPassword: Boolean)

data class Person(
    val id: String, val name: String, val owner: Boolean, val forceMuted: Boolean, val hasPhoto: Boolean,
    val micMuted: Boolean, val sharing: Boolean, val typing: Boolean, val recording: Boolean,
)

data class Reply(val id: String, val author: String, val preview: String)

data class Message(
    val seq: Long, val id: String, val senderId: String, val senderName: String, val kind: String,
    val content: String, val duration: Double, val reply: Reply?, val createdAt: Double, val hasPhoto: Boolean,
)

enum class Screen { LOADING, ENTRY, ROOM, LEFT }

fun JSONObject.toMe() = Me(
    getString("id"), getString("name"), optBoolean("owner"), optBoolean("has_photo"), optBoolean("needs_password")
)

private fun JSONObject.toPerson() = Person(
    getString("id"), getString("name"), optBoolean("owner"), optBoolean("force_muted"), optBoolean("has_photo"),
    optBoolean("mic_muted"), optBoolean("sharing"), optBoolean("typing"), optBoolean("recording")
)

private fun JSONObject.toMessage() = Message(
    getLong("seq"), getString("id"), getString("sender_id"), getString("sender_name"), getString("kind"),
    if (isNull("content")) "" else getString("content"), if (isNull("duration")) 0.0 else getDouble("duration"),
    optJSONObject("reply")?.let { Reply(it.optString("id"), it.optString("author"), it.optString("preview")) },
    optDouble("created_at"), optBoolean("sender_has_photo")
)

@SuppressLint("StaticFieldLeak")
object Room {
    lateinit var app: Application
        private set
    lateinit var rtc: Rtc
        private set
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    var screen by mutableStateOf(Screen.LOADING)
    var notice by mutableStateOf("")
    var entryError by mutableStateOf("")
    var ownerSetup by mutableStateOf(false)
    var me by mutableStateOf<Me?>(null)
    var people by mutableStateOf(listOf<Person>())
    var online by mutableStateOf(true)
    var micMuted by mutableStateOf(false)
    var deafened by mutableStateOf(false)
    var forceMuted by mutableStateOf(false)
    var sharing by mutableStateOf(false)
    var arrival by mutableStateOf("")
    var blocked by mutableStateOf("")
    var chatOpen by mutableStateOf(false)
    var unread by mutableStateOf(0)
    var messages by mutableStateOf(listOf<Message>())
    var replyTo by mutableStateOf<Message?>(null)
    var photoVersion by mutableStateOf(0)
    val videos: SnapshotStateMap<String, VideoTrack> = mutableStateMapOf()
    val speaking: SnapshotStateMap<String, Boolean> = mutableStateMapOf()
    val volumes: SnapshotStateMap<String, Float> = mutableStateMapOf()
    val mutedForMe: SnapshotStateMap<String, Boolean> = mutableStateMapOf()

    private val peers = mutableMapOf<String, Peer>()
    private val voices = mutableMapOf<String, MutableList<AudioTrack>>()
    private var captured = Pair(0, 0)
    private var loop: Job? = null
    private var session = 0
    private var eventCursor = 0L
    private var signalCursor = 0L
    private var messageCursor = 0L
    private var failures = 0
    private var active = false

    fun init(application: Application) {
        if (::app.isInitialized) return
        app = application
        Api.init(application)
        rtc = Rtc(application)
        application.getSystemService(DisplayManager::class.java).registerDisplayListener(
            object : DisplayManager.DisplayListener {
                override fun onDisplayAdded(displayId: Int) {}
                override fun onDisplayRemoved(displayId: Int) {}
                override fun onDisplayChanged(displayId: Int) = resizeCapture()
            },
            Handler(Looper.getMainLooper()),
        )
        boot()
    }

    fun toast(text: String) {
        notice = text
    }

    private fun report(error: Throwable) {
        if (error is CancellationException) throw error
        toast(error.message ?: "Algo deu errado.")
    }

    fun launch(block: suspend () -> Unit) {
        scope.launch {
            try { block() } catch (error: Exception) { report(error) }
        }
    }


    private var bootJob: Job? = null

    fun connect(address: String, done: (String?) -> Unit) {
        val server = Api.normalize(address)
            ?: return done("Endereço inválido. Use o link https:// ou http://127.0.0.1:8080.")
        if (server != Api.server) {
            Api.token = ""
            Api.server = server
            me = null
        }
        entryError = ""
        if (me != null) done(null) else boot(done)
    }

    fun boot(done: (String?) -> Unit = {}) {
        bootJob?.cancel()
        if (Api.server.isEmpty()) {
            screen = Screen.ENTRY
            return
        }
        screen = Screen.LOADING
        bootJob = scope.launch {
            try {
                ownerSetup = Api.get("/api/status").optBoolean("owner_setup_needed")
                if (Api.token.isNotEmpty()) {
                    me = Api.get("/api/me").toMe()
                    screen = Screen.LEFT
                } else screen = Screen.ENTRY
                entryError = ""
                done(null)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is ApiError && error.status == 401) Api.token = ""
                entryError = error.message ?: "Não foi possível falar com o servidor."
                screen = Screen.ENTRY
                val reached = error is ApiError && error.status in 400..499 && error.status != 404
                done(if (reached) null else "Não consegui falar com ${Api.server}\n${error.message}")
            }
        }
    }

    fun authenticate(address: String, name: String, password: String, register: Boolean, code: String) {
        val server = Api.normalize(address)
        if (server == null) {
            entryError = "Endereço inválido. Use o link https:// da sala ou http://127.0.0.1:8080."
            return
        }
        entryError = ""
        if (server != Api.server) Api.token = ""
        Api.server = server
        screen = Screen.LOADING
        scope.launch {
            try {
                ownerSetup = Api.get("/api/status").optBoolean("owner_setup_needed")
                val body = JSONObject().put("name", name).put("password", password)
                val path = when {
                    ownerSetup -> "/api/bootstrap".also { body.put("code", code.trim()) }
                    register -> "/api/register"
                    else -> "/api/login"
                }
                Api.token = Api.post(path, body).getString("token")
                me = Api.get("/api/me").toMe()
                ownerSetup = false
                screen = Screen.LEFT
                enter()
            } catch (error: Exception) {
                entryError = if (ownerSetup && code.isBlank()) "Preencha o código do proprietário que aparece no Termux."
                else error.message ?: "Não foi possível entrar."
                screen = Screen.ENTRY
            }
        }
    }

    fun logout() {
        launch {
            leaveNow()
            try { Api.post("/api/logout") } catch (error: Exception) { }
            Api.token = ""
            me = null
            screen = Screen.ENTRY
        }
    }

    fun enter() {
        if (active) return
        launch {
            val result = Api.post("/api/enter")
            me = result.getJSONObject("profile").toMe()
            eventCursor = result.optLong("event_cursor")
            signalCursor = 0
            messageCursor = 0
            messages = emptyList()
            unread = 0
            failures = 0
            session++
            active = true
            micMuted = false
            deafened = false
            try { readIce(Api.get("/api/config")) } catch (error: Exception) { }
            rtc.startMic()
            rtc.micTrack?.setEnabled(true)
            routeAudio(true)
            CallService.start(app)
            screen = Screen.ROOM
            fetchMessages()
            startLoop()
        }
    }

    private fun readIce(config: JSONObject) {
        val list = config.optJSONArray("ice_servers") ?: return
        val servers = (0 until list.length()).flatMap { index ->
            val item = list.getJSONObject(index)
            val many = item.optJSONArray("urls")
            val urls = if (many != null) (0 until many.length()).map { many.getString(it) } else listOf(item.getString("urls"))
            urls.map {
                PeerConnection.IceServer.builder(it)
                    .setUsername(item.optString("username"))
                    .setPassword(item.optString("credential"))
                    .createIceServer()
            }
        }
        if (servers.isNotEmpty()) rtc.iceServers = servers
    }

    fun leave() {
        launch {
            leaveNow()
            screen = Screen.LEFT
        }
    }

    private suspend fun leaveNow() {
        if (!active) return
        stopShare()
        stopLocal()
        try { Api.post("/api/leave") } catch (error: Exception) { }
    }

    private fun stopLocal() {
        active = false
        session++
        loop?.cancel()
        Voice.stopAll()
        stopCapture()
        peers.keys.toList().forEach { dropPeer(it) }
        people = emptyList()
        speaking.clear()
        chatOpen = false
        replyTo = null
        arrival = ""
        Sounds.stopPortal()
        rtc.micTrack?.setEnabled(false)
        routeAudio(false)
        CallService.stop(app)
    }


    private fun startLoop() {
        loop?.cancel()
        loop = scope.launch {
            var turn = 0
            while (isActive) {
                sync()
                if (!active) break
                if (turn++ % 2 == 1) try { fetchMessages() } catch (error: Exception) {
                    if (error is CancellationException) throw error
                }
                repeat(3) {
                    delay(300)
                    readLevels()
                }
            }
        }
    }

    private suspend fun sync() {
        val current = session
        try {
            val data = Api.get("/api/sync?events=$eventCursor&signals=$signalCursor")
            if (current != session) return
            failures = 0
            online = true
            eventCursor = data.optLong("event_cursor", eventCursor)
            signalCursor = data.optLong("signal_cursor", signalCursor)
            applyForceMute(data.optBoolean("force_mute"))
            val list = data.getJSONArray("people")
            updatePeople((0 until list.length()).map { list.getJSONObject(it).toPerson() })
            val events = data.getJSONArray("events")
            for (index in 0 until events.length()) handleEvent(events.getJSONObject(index), data.optBoolean("entry_effect", true))
            val signals = data.getJSONArray("signals")
            for (index in 0 until signals.length()) {
                val item = signals.getJSONObject(index)
                try {
                    handleSignal(item.getString("from"), item.getJSONObject("payload"))
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    android.util.Log.w("MiniDiscord", "Sinal WebRTC", error)
                }
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            if (current != session) return
            val status = (error as? ApiError)?.status ?: 0
            when {
                status == 410 -> rejoin()
                status == 423 || status == 401 || status == 403 -> {
                    stopShare()
                    stopLocal()
                    val message = error.message.orEmpty()
                    blocked = when {
                        status == 423 -> if (message.startsWith("A sala foi trancada")) "locked" else "kick"
                        status == 403 && message.startsWith("Sua conta foi banida") -> "ban"
                        else -> ""
                    }
                    if (status == 401) {
                        Api.token = ""
                        screen = Screen.ENTRY
                    } else screen = Screen.LEFT
                }
                else -> if (++failures >= 3) online = false
            }
        }
    }

    private suspend fun rejoin() {
        peers.keys.toList().forEach { dropPeer(it) }
        val result = Api.post("/api/enter")
        eventCursor = result.optLong("event_cursor", eventCursor)
        signalCursor = 0
        Api.post("/api/presence", JSONObject().put("mic_muted", micMuted).put("sharing", sharing))
    }

    private suspend fun updatePeople(list: List<Person>) {
        val myId = me?.id ?: return
        people = list
        val others = list.map { it.id }.filter { it != myId }.toSet()
        peers.keys.filter { it !in others }.forEach { dropPeer(it) }
        others.filter { it !in peers }.forEach { createPeer(it) }
    }

    private suspend fun handleEvent(event: JSONObject, effect: Boolean) {
        val payload = event.getJSONObject("payload")
        val user = payload.optString("user_id")
        when (event.getString("kind")) {
            "owner_join" -> if (effect) ownerArrival(payload.optString("name")) else Sounds.event("join")
            "member_join" -> Sounds.event("join")
            "member_leave" -> Sounds.event("leave")
            "share_started" -> Sounds.event("shareOn")
            "profile_changed", "profile_photo" -> {
                photoVersion++
                messageCursor = 0
                messages = emptyList()
                fetchMessages()
            }
            "message_deleted" -> {
                val id = payload.optString("message_id")
                Voice.stopIf(id)
                messages = messages.filter { it.id != id }
            }
            "share_stopped" -> if (user != me?.id) Sounds.event("shareOff")
        }
    }


    private fun createPeer(userId: String): Peer? {
        peers[userId]?.let { return it }
        val myId = me?.id ?: return null
        val peer = Peer(userId, myId > userId)
        val observer = object : PeerConnection.Observer {
            override fun onIceCandidate(candidate: IceCandidate) {
                signal(userId, JSONObject().put("candidate", candidate.toJson()))
            }
            override fun onRenegotiationNeeded() {
                scope.launch { offer(peer) }
            }
            override fun onTrack(transceiver: RtpTransceiver) {
                scope.launch {
                    if (peer.closed) return@launch
                    when (val track = transceiver.receiver.track()) {
                        is VideoTrack -> videos[userId] = track
                        is AudioTrack -> {
                            voices.getOrPut(userId) { mutableListOf() }.add(track)
                            applyVolume(userId)
                        }
                    }
                }
            }
            override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
                if (state == PeerConnection.PeerConnectionState.FAILED) scope.launch {
                    if (!peer.closed) peer.connection.restartIce()
                }
            }
            override fun onSignalingChange(state: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
            override fun onAddStream(stream: MediaStream) {}
            override fun onRemoveStream(stream: MediaStream) {}
            override fun onDataChannel(channel: DataChannel) {}
        }
        if (!rtc.createPeer(peer, observer)) return null
        peers[userId] = peer
        return peer
    }

    private fun signal(to: String, payload: JSONObject) {
        scope.launch {
            try {
                Api.post("/api/signal", JSONObject().put("to", to).put("payload", payload))
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                android.util.Log.w("MiniDiscord", "Envio de sinal", error)
            }
        }
    }

    private suspend fun offer(peer: Peer) {
        peer.lock.lock()
        try {
            if (peer.closed || peer.connection.signalingState() != PeerConnection.SignalingState.STABLE) return
            val description = peer.connection.setLocal()
            signal(peer.userId, JSONObject().put("description", description.toJson()))
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            android.util.Log.w("MiniDiscord", "Oferta", error)
        } finally {
            peer.lock.unlock()
        }
    }

    private suspend fun handleSignal(from: String, payload: JSONObject) {
        if (payload.optString("type") == "shareQuality") {
            applyQuality(from, payload.optString("quality"))
            return
        }
        val peer = createPeer(from) ?: return
        peer.lock.lock()
        try {
            if (peer.closed) return
            val connection = peer.connection
            val description = payload.optJSONObject("description")
            val candidate = payload.optJSONObject("candidate")
            if (description != null) {
                val type = SessionDescription.Type.fromCanonicalForm(description.getString("type"))
                val collision = type == SessionDescription.Type.OFFER &&
                    connection.signalingState() != PeerConnection.SignalingState.STABLE
                peer.ignoreOffer = !peer.polite && collision
                if (peer.ignoreOffer) return
                connection.setRemote(SessionDescription(type, description.getString("sdp")))
                peer.pending.forEach { connection.addIceCandidate(it) }
                peer.pending.clear()
                if (type == SessionDescription.Type.OFFER) {
                    val answer = connection.setLocal()
                    signal(from, JSONObject().put("description", answer.toJson()))
                }
            } else if (candidate != null && !peer.ignoreOffer) {
                val ice = IceCandidate(
                    candidate.optString("sdpMid"), candidate.optInt("sdpMLineIndex"), candidate.getString("candidate")
                )
                if (connection.remoteDescription == null) peer.pending.add(ice) else connection.addIceCandidate(ice)
            }
        } finally {
            peer.lock.unlock()
        }
    }

    private fun dropPeer(userId: String) {
        val peer = peers.remove(userId) ?: return
        peer.closed = true
        videos.remove(userId)
        voices.remove(userId)
        speaking.remove(userId)
        scope.launch {
            peer.lock.lock()
            try { peer.connection.dispose() } finally { peer.lock.unlock() }
        }
    }

    private fun readLevels() {
        var mineDone = false
        for (peer in peers.values) {
            if (peer.closed) continue
            val id = peer.userId
            val checkMine = !mineDone
            mineDone = true
            peer.connection.getStats { report ->
                var theirs = 0.0
                var mine = 0.0
                report.statsMap.values.forEach { stat ->
                    if (stat.members["kind"] == "audio") {
                        val level = (stat.members["audioLevel"] as? Double) ?: 0.0
                        if (stat.type == "inbound-rtp") theirs = maxOf(theirs, level)
                        if (stat.type == "media-source") mine = maxOf(mine, level)
                    }
                }
                scope.launch {
                    speaking[id] = theirs > 0.02
                    if (checkMine) me?.id?.let { speaking[it] = !micMuted && mine > 0.02 }
                }
            }
        }
    }


    fun toggleMic() {
        if (forceMuted) return toast("O dono silenciou o seu microfone.")
        setMic(!micMuted)
        tell("mic_muted", micMuted)
    }

    private fun setMic(muted: Boolean) {
        micMuted = muted
        syncMic()
        Sounds.event("mic", muted)
        presence()
        CallService.refresh(app)
    }

    fun syncMic() {
        rtc.micTrack?.setEnabled(!micMuted || ScreenAudio.active)
    }

    fun muteAll(on: Boolean) = launch {
        people.filter { !it.owner }.forEach { Api.post("/api/admin/mute", JSONObject().put("user_id", it.id).put("on", on)) }
        toast(if (on) "Todos foram silenciados." else "Microfones liberados.")
    }

    private fun applyForceMute(on: Boolean) {
        if (on == forceMuted) return
        forceMuted = on
        if (on && !micMuted) setMic(true)
        toast(if (on) "O dono silenciou o seu microfone." else "Seu microfone foi liberado.")
    }

    fun toggleDeafen() {
        deafened = !deafened
        peers.keys.forEach { applyVolume(it) }
        tell("audio_muted", deafened)
        Sounds.event("audio", deafened)
        CallService.refresh(app)
    }

    private fun presence() {
        launch { Api.post("/api/presence", JSONObject().put("mic_muted", micMuted).put("sharing", sharing)) }
    }

    private fun tell(kind: String, muted: Boolean = false) {
        launch { Api.post("/api/event", JSONObject().put("kind", kind).put("muted", muted)) }
    }

    fun setVolume(userId: String, value: Float) {
        volumes[userId] = value
        applyVolume(userId)
    }

    fun toggleMutedForMe(userId: String) {
        mutedForMe[userId] = mutedForMe[userId] != true
        applyVolume(userId)
    }

    private fun applyVolume(userId: String) {
        val peer = peers[userId] ?: return
        if (peer.closed) return
        val volume = if (deafened || mutedForMe[userId] == true) 0f else (volumes[userId] ?: 1f).coerceAtMost(1f)
        voices[userId]?.forEach { track ->
            try { track.setVolume(volume.toDouble()) } catch (error: IllegalStateException) { }
        }
    }


    fun captureSize(): Pair<Int, Int> {
        val metrics = android.util.DisplayMetrics()
        @Suppress("DEPRECATION")
        (app.getSystemService(android.content.Context.WINDOW_SERVICE) as android.view.WindowManager)
            .defaultDisplay.getRealMetrics(metrics)
        val scale = minOf(1f, 1280f / maxOf(metrics.widthPixels, metrics.heightPixels))
        return Pair((metrics.widthPixels * scale).toInt() / 2 * 2, (metrics.heightPixels * scale).toInt() / 2 * 2)
    }

    fun startCapture(permission: Intent) {
        if (!active || sharing) return
        try {
            val size = captureSize()
            captured = size
            val track = rtc.startScreen(permission, size.first, size.second) { scope.launch { stopShare() } }
            sharing = true
            peers.values.filter { !it.closed }.forEach {
                it.screenSender = it.connection.addTrack(track, listOf("screen"))
                setEncoding(it, 6_000_000)
            }
            syncMic()
            presence()
            tell("share_started")
        } catch (error: Exception) {
            rtc.stopScreen()
            sharing = false
            CallService.start(app)
            toast("Não foi possível compartilhar a tela: ${error.message}")
        }
    }

    fun resizeCapture() {
        if (!sharing) return
        val size = captureSize()
        if (size == captured) return
        captured = size
        rtc.resizeScreen(size.first, size.second)
    }

    private fun stopCapture() {
        if (!sharing) return
        sharing = false
        peers.values.filter { !it.closed }.forEach { peer ->
            peer.screenSender?.let { peer.connection.removeTrack(it) }
            peer.screenSender = null
        }
        rtc.stopScreen()
        syncMic()
    }

    fun stopShare() {
        if (!sharing) return
        stopCapture()
        CallService.start(app)
        presence()
        tell("share_stopped")
        CallService.refresh(app)
    }

    private fun setEncoding(peer: Peer, bitrate: Int, scale: Double = 1.0) {
        val sender = peer.screenSender ?: return
        val parameters = sender.parameters
        parameters.encodings.forEach {
            it.maxBitrateBps = bitrate
            it.scaleResolutionDownBy = scale
            it.maxFramerate = 30
        }
        parameters.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
        sender.setParameters(parameters)
    }

    private fun applyQuality(userId: String, quality: String) {
        val peer = peers[userId] ?: return
        when (quality) {
            "low" -> setEncoding(peer, 600_000, 1.8)
            "high" -> setEncoding(peer, 8_000_000)
            else -> setEncoding(peer, 6_000_000)
        }
    }

    fun askQuality(userId: String, quality: String) {
        launch { Api.post("/api/share-quality", JSONObject().put("to", userId).put("quality", quality)) }
    }


    suspend fun fetchMessages() {
        val current = session
        val first = messageCursor == 0L
        val data = Api.get(if (first) "/api/messages" else "/api/messages?after=$messageCursor")
        if (current != session) return
        val list = data.getJSONArray("messages")
        val fresh = (0 until list.length()).map { list.getJSONObject(it).toMessage() }
        if (fresh.isEmpty()) return
        messageCursor = maxOf(messageCursor, fresh.last().seq)
        messages = (messages + fresh).distinctBy { it.id }.sortedBy { it.seq }
        val others = fresh.count { it.senderId != me?.id }
        if (!first && others > 0 && !chatOpen) {
            unread += others
            Sounds.event("message")
        }
    }

    fun loadOlder() {
        val oldest = messages.firstOrNull()?.seq ?: return
        launch {
            val list = Api.get("/api/messages?before=$oldest").getJSONArray("messages")
            if (list.length() == 0) toast("Não há mensagens mais antigas.")
            val older = (0 until list.length()).map { list.getJSONObject(it).toMessage() }
            messages = (older + messages).distinctBy { it.id }.sortedBy { it.seq }
        }
    }

    fun send(text: String, onFail: () -> Unit) {
        val reply = replyTo
        replyTo = null
        scope.launch {
            try {
                val body = JSONObject().put("content", text)
                if (reply != null) body.put("reply_to", reply.id)
                Api.post("/api/messages", body)
                fetchMessages()
            } catch (error: Exception) {
                onFail()
                report(error)
            }
        }
    }

    fun sendAudio(bytes: ByteArray, seconds: Double) {
        val reply = replyTo
        replyTo = null
        launch {
            val headers = mutableMapOf("X-Audio-Duration" to seconds.toString())
            if (reply != null) headers["X-Reply-To"] = reply.id
            Api.upload("/api/audio", bytes, "audio/mp4", headers)
            fetchMessages()
        }
    }

    fun delete(message: Message) {
        launch {
            Api.post("/api/messages/${message.id}/delete")
            Voice.stopIf(message.id)
            messages = messages.filter { it.id != message.id }
        }
    }

    fun typing(typing: Boolean, recording: Boolean? = null) {
        if (!active) return
        scope.launch {
            val body = JSONObject().put("typing", typing)
            if (recording != null) body.put("recording", recording)
            try { Api.post("/api/typing", body) } catch (error: Exception) {
                if (error is CancellationException) throw error
            }
        }
    }


    fun admin(action: String, body: JSONObject, after: () -> Unit = {}) {
        launch {
            Api.post("/api/admin/$action", body)
            after()
        }
    }

    fun rename(name: String) {
        launch {
            Api.post("/api/profile/name", JSONObject().put("name", name))
            me = Api.get("/api/me").toMe()
            toast("Nome atualizado.")
        }
    }

    fun setPhoto(jpeg: ByteArray?) {
        launch {
            if (jpeg == null) Api.post("/api/profile/photo/delete")
            else Api.upload("/api/profile/photo", jpeg, "image/jpeg")
            me = Api.get("/api/me").toMe()
            photoVersion++
        }
    }

    fun createPassword(password: String) {
        launch {
            Api.post("/api/account/password", JSONObject().put("password", password))
            me = Api.get("/api/me").toMe()
        }
    }


    fun unblock() {
        if (blocked == "ban") {
            Api.token = ""
            me = null
            screen = Screen.ENTRY
        } else enter()
        blocked = ""
    }

    fun checkLock() = launch {
        if (!Api.get("/api/status").optBoolean("locked")) {
            blocked = ""
            enter()
        }
    }

    private fun ownerArrival(name: String) {
        arrival = name
        Sounds.portal()
        val vibrator = app.getSystemService(Vibrator::class.java)
        vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(40, 300, 50, 250, 60, 200, 80, 150, 300, 60, 200, 250, 60, 390, 60, 390, 60, 390, 60), -1))
        scope.launch {
            delay(8000)
            arrival = ""
            Sounds.stopPortal()
        }
    }

    private fun routeAudio(call: Boolean) {
        val audio = app.getSystemService(AudioManager::class.java)
        audio.mode = if (call) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
        if (Build.VERSION.SDK_INT >= 31) {
            if (!call) return audio.clearCommunicationDevice()
            val devices = audio.availableCommunicationDevices
            val headset = devices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it.type == AudioDeviceInfo.TYPE_USB_HEADSET
            }
            val target = headset ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            if (target != null) audio.setCommunicationDevice(target)
        } else {
            @Suppress("DEPRECATION")
            audio.isSpeakerphoneOn = call && !audio.isWiredHeadsetOn
        }
    }
}
