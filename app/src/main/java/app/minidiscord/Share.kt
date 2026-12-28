package app.minidiscord

import android.os.Handler
import android.os.Looper
import android.app.Activity
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack
import kotlin.math.roundToInt

@Composable
private fun Video(track: VideoTrack, modifier: Modifier, onRatio: (Float) -> Unit) {
    key(track) {
        AndroidView(
            factory = { context ->
                SurfaceViewRenderer(context).apply {
                    val view = this
                    init(Room.rtc.egl.eglBaseContext, object : RendererCommon.RendererEvents {
                        override fun onFirstFrameRendered() {}
                        override fun onFrameResolutionChanged(width: Int, height: Int, rotation: Int) {
                            if (width <= 0 || height <= 0) return
                            val ratio = if (rotation % 180 == 0) width.toFloat() / height else height.toFloat() / width
                            Handler(Looper.getMainLooper()).post { onRatio(ratio) }
                        }
                    })
                    setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
                    setEnableHardwareScaler(false)
                    runCatching { track.addSink(this) }
                }
            },
            modifier = modifier,
            onRelease = { view ->
                runCatching { track.removeSink(view) }
                view.release()
            },
        )
    }
}

@Composable
fun ShareTile(person: Person, track: VideoTrack, open: () -> Unit) {
    var ratio by remember(track) { mutableStateOf(16f / 9f) }
    Column(Modifier.fillMaxWidth().clip(CardShape).background(Surface1)) {
        BoxWithConstraints(Modifier.fillMaxWidth().height(300.dp).background(Color.Black), Alignment.Center) {
            val tall = ratio < maxWidth / maxHeight
            val size = if (tall) Modifier.size(maxHeight * ratio, maxHeight) else Modifier.size(maxWidth, maxWidth / ratio)
            Video(track, size) { ratio = it }
            Box(Modifier.fillMaxSize().clickable(onClick = open))
        }
        Row(Modifier.fillMaxWidth().clickable(onClick = open).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Tela de ${person.name}", Modifier.weight(1f))
            Glyph(R.drawable.ic_expand, "Ampliar", Muted, 18.dp)
        }
    }
}

@Composable
fun ShareViewer(person: Person, track: VideoTrack, close: () -> Unit) {
    var ratio by remember(track) { mutableStateOf(16f / 9f) }
    var zoom by remember { mutableStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val activity = LocalContext.current as? Activity
    DisposableEffect(Unit) {
        activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }
    BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black).clipToBounds(), Alignment.Center) {
        val density = LocalDensity.current
        val boxWidth = with(density) { maxWidth.toPx() }
        val boxHeight = with(density) { maxHeight.toPx() }
        val tall = ratio < boxWidth / boxHeight
        val width = if (tall) boxHeight * ratio else boxWidth
        val height = if (tall) boxHeight else boxWidth / ratio
        val size = with(density) { Modifier.requiredSize((width * zoom).toDp(), (height * zoom).toDp()) }
        Video(track, Modifier.offset { IntOffset(offset.x.roundToInt(), offset.y.roundToInt()) }.then(size)) { ratio = it }
        Box(
            Modifier.fillMaxSize().pointerInput(width, height, boxWidth, boxHeight) {
                detectTransformGestures { centroid, pan, change, _ ->
                    val next = (zoom * change).coerceIn(1f, 5f)
                    val point = centroid - Offset(boxWidth / 2, boxHeight / 2)
                    val moved = point - (point - offset) * (next / zoom) + pan
                    val limitX = maxOf(0f, (width * next - boxWidth) / 2)
                    val limitY = maxOf(0f, (height * next - boxHeight) / 2)
                    zoom = next
                    offset = Offset(moved.x.coerceIn(-limitX, limitX), moved.y.coerceIn(-limitY, limitY))
                }
            },
        )
        Row(
            Modifier.align(Alignment.TopCenter).fillMaxWidth().background(Color(0x99000000)).padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(close) { Glyph(R.drawable.ic_close, "Fechar") }
            Text(person.name, Modifier.weight(1f))
            TextButton({ Room.askQuality(person.id, "low") }) { Text("Baixa") }
            TextButton({ Room.askQuality(person.id, "balanced") }) { Text("Média") }
            TextButton({ Room.askQuality(person.id, "high") }) { Text("Alta") }
        }
        if (zoom > 1f) {
            TextButton(
                { zoom = 1f; offset = Offset.Zero },
                Modifier.align(Alignment.BottomCenter).padding(16.dp).background(Color(0x99000000), CardShape),
            ) { Text("Voltar ao tamanho normal") }
        }
    }
}
