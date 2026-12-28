package app.minidiscord

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val Purple = Color(0xFF8B5CFF)

fun Modifier.glass(radius: Int, strong: Boolean = true): Modifier {
    val shape = RoundedCornerShape(radius.dp)
    val high = if (strong) 0.18f else 0.06f
    return clip(shape)
        .background(Brush.linearGradient(listOf(Color.White.copy(alpha = high), Color.White.copy(alpha = 0.04f), Color.White.copy(alpha = high / 2))))
        .border(1.dp, Brush.verticalGradient(listOf(Color.White.copy(alpha = if (strong) 0.45f else 0.16f), Color.White.copy(alpha = 0.08f))), shape)
}

@Composable
fun GlassButton(
    label: String, modifier: Modifier = Modifier, enabled: Boolean = true,
    strong: Boolean = true, icon: Int? = null, onClick: () -> Unit,
) {
    Row(
        modifier.fillMaxWidth().height(58.dp).alpha(if (enabled) 1f else 0.5f).glass(29, strong)
            .clickable(enabled = enabled, onClick = onClick),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Glyph(icon, null, Ink, 20.dp)
            Spacer(Modifier.width(10.dp))
        }
        Text(label, color = Ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun ModeSwitch(register: Boolean, change: (Boolean) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth().height(58.dp).glass(29, false).padding(4.dp)) {
        val half = maxWidth / 2
        val position by animateDpAsState(
            if (register) half else 0.dp, spring(dampingRatio = 0.75f, stiffness = 300f), label = "mode",
        )
        Box(Modifier.offset(x = position).width(half).fillMaxHeight().glass(25))
        Row(Modifier.fillMaxSize()) {
            listOf("Entrar" to false, "Criar conta" to true).forEach { (label, value) ->
                Box(
                    Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(25.dp)).clickable { change(value) },
                    contentAlignment = Alignment.Center,
                ) { Text(label, color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@Composable
fun GlassField(value: String, onChange: (String) -> Unit, hint: String, icon: Int, secret: Boolean = false, uri: Boolean = false) {
    var visible by remember { mutableStateOf(false) }
    TextField(
        value, onChange, Modifier.fillMaxWidth().glass(16, false), singleLine = true,
        placeholder = { Text(hint, color = Color.White) },
        leadingIcon = { Glyph(icon, null, Color.White) },
        trailingIcon = if (secret) {
            {
                IconButton({ visible = !visible }) {
                    Glyph(if (visible) R.drawable.ic_eye else R.drawable.ic_eye_off, "Mostrar ou ocultar a senha", Color.White)
                }
            }
        } else null,
        visualTransformation = if (secret && !visible) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            keyboardType = if (secret) KeyboardType.Password else if (uri) KeyboardType.Uri else KeyboardType.Text,
        ),
        colors = TextFieldDefaults.colors(
            focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
            focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
        ),
    )
}

@Composable
fun EntryFrame(content: @Composable ColumnScope.() -> Unit) {
    val motion = rememberInfiniteTransition(label = "stars")
    val phase by motion.animateFloat(
        0f, 1f, infiniteRepeatable(tween(3200, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "phase",
    )
    Box(Modifier.fillMaxSize().background(Color(0xFF020105))) {
        Canvas(Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val wave = Brush.linearGradient(listOf(Color(0xFF7B2FF7), Color(0xFF1A0B45)))
            drawPath(Path().apply { moveTo(0f, 0f); lineTo(w * 0.48f, 0f); cubicTo(w * 0.44f, h * 0.07f, w * 0.23f, h * 0.05f, 0f, h * 0.13f); close() }, wave, alpha = 0.35f)
            drawPath(Path().apply { moveTo(0f, h * 0.76f); cubicTo(w * 0.15f, h * 0.83f, w * 0.23f, h * 0.95f, w * 0.46f, h); lineTo(0f, h); close() }, wave, alpha = 0.4f)
            drawPath(Path().apply { moveTo(w, h * 0.82f); cubicTo(w * 0.82f, h * 0.88f, w * 0.69f, h * 0.89f, w * 0.55f, h); lineTo(w, h); close() }, wave, alpha = 0.35f)
            listOf(0.07f to 0.08f, 0.93f to 0.06f, 0.4f to 0.14f, 0.1f to 0.73f, 0.89f to 0.77f).forEachIndexed { index, (x, y) ->
                val step = if (index % 2 == 0) phase else 1f - phase
                val center = Offset(w * x, h * y + (step - 0.5f) * 6.dp.toPx())
                val r = (6 + 3 * step).dp.toPx()
                val star = Path().apply {
                    moveTo(center.x, center.y - r)
                    quadraticTo(center.x, center.y, center.x + r, center.y)
                    quadraticTo(center.x, center.y, center.x, center.y + r)
                    quadraticTo(center.x, center.y, center.x - r, center.y)
                    quadraticTo(center.x, center.y, center.x, center.y - r)
                    close()
                }
                drawPath(star, Purple, alpha = 0.55f + 0.45f * step)
            }
        }
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(30.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Spacer(Modifier.height(32.dp))
            Glyph(R.drawable.ic_chat, null, Purple, 68.dp)
            Text(
                buildAnnotatedString {
                    append("Mini ")
                    withStyle(SpanStyle(color = Purple)) { append("Discord") }
                },
                color = Color.White, fontSize = 40.sp, fontWeight = FontWeight.ExtraBold,
            )
            content()
        }
    }
}

@Composable
fun LinkScreen(done: () -> Unit) {
    var server by remember { mutableStateOf(Api.server) }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val context = LocalContext.current
    EntryFrame {
        GlassField(server, { server = it; error = "" }, "Link da sala", R.drawable.ic_link, uri = true)
        if (error.isNotEmpty()) Notice(error)
        GlassButton(if (busy) "Conectando..." else "Entrar", enabled = server.isNotBlank() && !busy) {
            busy = true
            error = ""
            Room.connect(server) { problem ->
                busy = false
                if (problem == null) done() else error = problem
            }
        }
        GlassButton("Sair", strong = false) { (context as? android.app.Activity)?.finishAndRemoveTask() }
    }
}

@Composable
fun Notice(message: String) {
    val offline = message.startsWith("Failed to connect") || message.startsWith("Unable to resolve")
    Text(
        if (offline) "Sem conexão com o servidor." else message,
        Modifier.fillMaxWidth().glass(16, false).padding(14.dp), color = Ink, fontSize = 14.sp,
    )
}
