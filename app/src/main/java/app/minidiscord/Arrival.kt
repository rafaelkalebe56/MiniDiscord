package app.minidiscord

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

@Composable
fun Arrival(name: String) {
    var time by remember { mutableStateOf(0L) }
    LaunchedEffect(name) {
        val start = withFrameMillis { it }
        while (true) time = withFrameMillis { it - start }
    }
    val owner = Room.people.firstOrNull { it.owner }
    val entry = ((time - 2000) / 500f).coerceIn(0f, 1f)
    Box(Modifier.fillMaxSize().background(Color(0xF204030C)), Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val unit = 1.dp.toPx()
            val t = time.toFloat()
            if (t < 2000) {
                for (i in 0 until 220) {
                    val d = ((i * 37 - t * .5f) % 500 + 500) % 500 * unit
                    val a = i * 2.4f + t / 250 + d / unit / 90
                    drawRect(Color.hsl(180f + i % 110, 1f, .65f), Offset(center.x + cos(a) * d, center.y + sin(a) * d), Size(4 * unit, 4 * unit))
                }
                for (i in 0 until 5) {
                    val r = (20 + i * 22) * unit * (t / 1200).coerceAtMost(1f)
                    drawArc(Color.hsl(180f + i * 25, 1f, .6f), (t / 200 + i) * 57.3f, 230f, false, center - Offset(r, r), Size(r * 2, r * 2), style = Stroke(6 * unit))
                }
            } else {
                rotate(t / 45) {
                    for (i in 0 until 14) rotate(i * 360f / 14) {
                        val ray = Path().apply { moveTo(center.x, center.y); lineTo(center.x + size.height, center.y - 45 * unit); lineTo(center.x + size.height, center.y + 45 * unit); close() }
                        drawPath(ray, Gold, alpha = .09f)
                    }
                }
                for (i in 0 until 130) {
                    val speed = .12f + (i % 7) * .03f
                    val y = ((i * 83 + (t - 2000) * speed) % (size.height / unit + 40)) * unit - 20 * unit
                    val x = (i * 149 % 1000) / 1000f * size.width + sin(t / 400 + i) * 8 * unit
                    drawRect(if (i % 2 == 0) Gold else Color(0xFFFFF1B0), Offset(x, y), Size(4 * unit, 8 * unit))
                }
                val ring = (t - 2000) * .7f * unit
                if (ring < 700 * unit) drawCircle(Gold, ring, alpha = 1 - ring / (700 * unit), style = Stroke(10 * unit))
                val life = ((t - 2000) % 450) / 450
                if (life < .7f) {
                    val random = Random(((t - 2000) / 450).toInt())
                    var x = random.nextFloat() * size.width
                    var y = 0f
                    val bolt = Path().apply { moveTo(x, y) }
                    while (y < size.height) {
                        y += 35 * unit
                        x += (random.nextFloat() - .5f) * 90 * unit
                        bolt.lineTo(x, y)
                    }
                    drawPath(bolt, Color(0xFF9D7BFF), alpha = (1 - life) * .5f, style = Stroke(10 * unit))
                    drawPath(bolt, Color.White, alpha = 1 - life, style = Stroke(3 * unit))
                }
            }
        }
        Column(Modifier.alpha(entry).scale(2.2f - 1.2f * entry), horizontalAlignment = Alignment.CenterHorizontally) {
            Canvas(Modifier.size(120.dp, 84.dp)) {
                val w = size.width / 120
                val gold = Brush.linearGradient(listOf(Color(0xFFFFF4C2), Color(0xFFFFC83D), Color(0xFFA86B00)))
                val crown = Path().apply {
                    moveTo(14 * w, 64 * w)
                    listOf(7 to 20, 36 to 42, 60 to 8, 84 to 42, 113 to 20, 106 to 64).forEach { lineTo(it.first * w, it.second * w) }
                    close()
                }
                drawPath(crown, gold)
                drawRect(gold, Offset(14 * w, 68 * w), Size(92 * w, 11 * w))
                listOf(7 to 17, 60 to 7, 113 to 17).forEach { drawCircle(gold, 6 * w, Offset(it.first * w, it.second * w)) }
                drawCircle(Color(0xFF35E6FF), 7 * w, Offset(60 * w, 52 * w))
                listOf(34, 86).forEach { drawCircle(Color(0xFFB57BFF), 5 * w, Offset(it * w, 55 * w)) }
            }
            Box(Modifier.size(180.dp), Alignment.Center) {
                Canvas(Modifier.fillMaxSize().rotate(time / 7f)) {
                    drawCircle(Brush.sweepGradient(listOf(Gold, Color(0xFFB57BFF), Color(0xFF35E6FF), Gold)), style = Stroke(6.dp.toPx()))
                }
                if (owner != null) Avatar(owner.id, owner.name, owner.hasPhoto, 156.dp)
            }
            Spacer(Modifier.height(24.dp))
            Text(name, color = Color(0xFFFFD66B), fontSize = 38.sp, fontWeight = FontWeight.ExtraBold)
            Text("entrou na chamada", color = Color(0xFFD8D0F5))
        }
    }
}
