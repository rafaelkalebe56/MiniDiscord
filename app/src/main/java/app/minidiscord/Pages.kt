package app.minidiscord

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

@Composable
fun RoundButton(icon: Int, label: String, tint: Color = Ink, onClick: () -> Unit) {
    Box(Modifier.size(46.dp).glass(23).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Glyph(icon, label, tint)
    }
}

@Composable
fun Page(title: String, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    BackHandler(onBack = close)
    Surface(Modifier.fillMaxSize(), color = Background) {
        Column {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundButton(R.drawable.ic_back, "Voltar", onClick = close)
                Spacer(Modifier.width(14.dp))
                Text(title, fontSize = 21.sp, fontWeight = FontWeight.Bold)
            }
            Column(
                Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp), content = content,
            )
        }
    }
}

@Composable
fun BlockedScreen(kind: String) {
    LaunchedEffect(kind) {
        while (kind == "locked") {
            delay(3000)
            Room.checkLock()
        }
    }
    BackHandler {}
    Surface(Modifier.fillMaxSize(), color = Background) {
        Column(Modifier.padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Glyph(
                when (kind) { "ban" -> R.drawable.ic_ban; "locked" -> R.drawable.ic_lock_room; else -> R.drawable.ic_leave },
                null, Ink, 76.dp,
            )
            Spacer(Modifier.height(18.dp))
            Text(
                when (kind) { "ban" -> "Conta banida"; "locked" -> "A sala foi trancada por um administrador"; else -> "Você foi removido da chamada" },
                fontSize = 22.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(8.dp))
            if (kind == "locked") Text("Tente novamente mais tarde.", color = Muted)
            else {
                Spacer(Modifier.height(16.dp))
                GlassButton(if (kind == "ban") "Voltar ao início" else "Entrar novamente") { Room.unblock() }
            }
        }
    }
}
