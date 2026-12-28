package app.minidiscord

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val Background = Color(0xFF111214)
val Surface1 = Color(0xFF1A1C1F)
val Surface2 = Color(0xFF24272B)
val Line = Color(0xFF33373D)
val Ink = Color(0xFFECEDEF)
val Muted = Color(0xFF9A9FA8)
val Green = Color(0xFF2EE676)
val Red = Color(0xFFFF5A63)
val Gold = Color(0xFFE9B949)

@Composable
fun AppTheme(content: @Composable () -> Unit) {
    val colors = darkColorScheme(
        primary = Ink, onPrimary = Background, secondary = Ink, onSecondary = Background,
        secondaryContainer = Surface2, onSecondaryContainer = Ink, tertiary = Green,
        background = Background, onBackground = Ink, surface = Surface1, onSurface = Ink,
        surfaceVariant = Surface2, onSurfaceVariant = Muted, outline = Line, error = Red,
        surfaceContainer = Surface1, surfaceContainerHigh = Surface1, surfaceContainerHighest = Surface2,
        primaryContainer = Surface2, onPrimaryContainer = Ink,
    )
    MaterialTheme(colorScheme = colors, content = content)
}

@Composable
fun Glyph(id: Int, label: String?, tint: Color = Ink, size: Dp = 22.dp) {
    Icon(painterResource(id), label, tint = tint, modifier = Modifier.size(size))
}

private val photos = LruCache<String, ImageBitmap>(24)

@Composable
fun Avatar(userId: String, name: String, hasPhoto: Boolean, size: Dp, speaking: Boolean = false) {
    val key = "$userId:${Room.photoVersion}"
    val photo by produceState(if (hasPhoto) photos.get(key) else null, key, hasPhoto) {
        value = if (!hasPhoto) null else photos.get(key) ?: try {
            val bytes = Api.bytes("/api/photo/$userId")
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()?.also { photos.put(key, it) }
        } catch (error: java.io.IOException) {
            null
        }
    }
    val ring = if (speaking) Modifier.border(2.dp, Green, CircleShape).padding(3.dp) else Modifier.padding(3.dp)
    Box(Modifier.size(size).then(ring).clip(CircleShape).background(Surface2), Alignment.Center) {
        val image = photo
        if (image != null) Image(image, name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Text(name.take(1).uppercase(), fontSize = (size.value * 0.38f).sp, fontWeight = FontWeight.SemiBold, color = Ink)
    }
}

val CardShape = RoundedCornerShape(16.dp)
