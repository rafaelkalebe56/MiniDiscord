package app.minidiscord

import androidx.compose.foundation.shape.CircleShape
import android.app.Activity
import android.media.projection.MediaProjectionManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

@Composable
fun AppScreen() {
    Surface(Modifier.fillMaxSize(), color = Background) {
        Box(Modifier.fillMaxSize().safeDrawingPadding()) {
            var linked by rememberSaveable { mutableStateOf(false) }
            if (!linked && Room.screen != Screen.ROOM) LinkScreen { linked = true }
            else when (Room.screen) {
                Screen.LOADING -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = Ink)
                Screen.ENTRY -> EntryScreen { linked = false }
                Screen.LEFT -> LeftScreen()
                Screen.ROOM -> RoomScreen()
            }
            if (Room.blocked.isNotEmpty()) BlockedScreen(Room.blocked)
            Toast(Modifier.align(Alignment.TopCenter))
            if (Room.arrival.isNotEmpty()) Arrival(Room.arrival)
            val me = Room.me
            if (me?.needsPassword == true) PasswordDialog()
        }
    }
}

@Composable
private fun Toast(modifier: Modifier) {
    val text = Room.notice
    if (text.isEmpty()) return
    LaunchedEffect(text) {
        delay(3500)
        Room.notice = ""
    }
    Text(text, modifier.padding(16.dp).clip(CardShape).background(Surface2).padding(14.dp), color = Ink)
}

@Composable
fun PasswordField(value: String, onChange: (String) -> Unit) {
    OutlinedTextField(
        value, onChange, Modifier.fillMaxWidth(), label = { Text("Senha") }, singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
    )
}

@Composable
private fun PasswordDialog() {
    var password by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = {},
        title = { Text("Crie uma senha") },
        text = { PasswordField(password) { password = it } },
        confirmButton = {
            TextButton({ Room.createPassword(password) }, enabled = password.length >= 8) { Text("Salvar") }
        },
    )
}

@Composable
private fun EntryScreen(changeLink: () -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var register by rememberSaveable { mutableStateOf(false) }
    EntryFrame {
        ModeSwitch(register) { register = it }
        GlassField(name, { if (it.length <= 15) name = it }, "Nome", R.drawable.ic_user)
        GlassField(password, { password = it }, "Senha", R.drawable.ic_lock_room, secret = true)
        if (Room.ownerSetup || Room.entryError.contains("proprietário")) {
            GlassField(code, { code = it }, "Código do proprietário (Termux)", R.drawable.ic_crown)
        }
        if (Room.entryError.isNotEmpty()) Notice(Room.entryError)
        GlassButton(if (register) "Criar conta" else "Entrar", enabled = name.isNotEmpty() && password.length >= 8) {
            Room.authenticate(Api.server, name, password, register, code)
        }
        GlassButton("Trocar link", strong = false, icon = R.drawable.ic_link, onClick = changeLink)
    }
}

@Composable
private fun LeftScreen() {
    Column(
        Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val me = Room.me ?: return@Column
        Avatar(me.id, me.name, me.hasPhoto, 96.dp)
        Spacer(Modifier.height(12.dp))
        Text(me.name, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
        Text("Você está fora da sala.", color = Muted)
        Spacer(Modifier.height(24.dp))
        GlassButton("Entrar na chamada") { Room.enter() }
        TextButton({ Room.logout() }) { Text("Sair da conta", color = Red) }
    }
}

@Composable
private fun RoomScreen() {
    val context = LocalContext.current
    var focus by rememberSaveable { mutableStateOf("") }
    var selected by rememberSaveable { mutableStateOf("") }
    var settings by rememberSaveable { mutableStateOf(false) }
    var owner by rememberSaveable { mutableStateOf(false) }
    val me = Room.me ?: return
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) CallService.share(context, data)
    }
    val shares = Room.people.filter { it.sharing && Room.videos[it.id] != null }
    val focused = shares.firstOrNull { it.id == focus }

    BackHandler {
        when {
            focus.isNotEmpty() -> focus = ""
            Room.chatOpen -> Room.chatOpen = false
            else -> (context as? Activity)?.moveTaskToBack(true)
        }
    }

    if (focused != null) {
        ShareViewer(focused, Room.videos.getValue(focused.id)) { focus = "" }
        return
    }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Na chamada", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                Text(
                    "${Room.people.size} de 5 · " + if (Room.online) "Conectado" else "Reconectando",
                    color = if (Room.online) Green else Red, fontSize = 13.sp,
                )
            }
            if (me.owner) {
                RoundButton(R.drawable.ic_owner, "Painel do dono", Gold) { owner = true }
                Spacer(Modifier.width(10.dp))
            }
            RoundButton(R.drawable.ic_sliders, "Ajustes") { settings = true }
        }

        if (Room.sharing) {
            Row(
                Modifier.padding(horizontal = 16.dp).fillMaxWidth().clip(CardShape).background(Surface1).padding(14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Glyph(R.drawable.ic_monitor, null, Green)
                Spacer(Modifier.width(10.dp))
                Text("Você está compartilhando a tela", Modifier.weight(1f))
                TextButton({ Room.stopShare() }) { Text("Parar", color = Red) }
            }
        }

        if (shares.isEmpty()) {
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().padding(12.dp)) {
                val available = maxHeight
                val width = if (Room.people.size <= 1) 220.dp else minOf(200.dp, (maxWidth - 12.dp) / 2)
                Box(
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = available),
                    contentAlignment = Alignment.Center,
                ) {
                    FlowRow(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Room.people.forEach { person ->
                            key(person.id) { PersonCard(person, me.id, Modifier.width(width)) { selected = person.id } }
                        }
                    }
                }
            }
        } else {
            LazyColumn(Modifier.weight(1f).padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(shares, key = { it.id }) { person ->
                    ShareTile(person, Room.videos.getValue(person.id)) { focus = person.id }
                }
            }
            LazyRow(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                items(Room.people, key = { it.id }) { person ->
                    Box(Modifier.clickable { if (person.id != me.id) selected = person.id }) {
                        Avatar(person.id, person.name, person.hasPhoto, 52.dp, Room.speaking[person.id] == true)
                    }
                }
            }
        }

        Dock(
            onShare = {
                if (Room.sharing) Room.stopShare()
                else permission.launch(context.getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent())
            },
        )
    }

    if (Room.chatOpen) ChatScreen()
    val person = Room.people.firstOrNull { it.id == selected }
    if (person != null) PersonDialog(person) { selected = "" }
    if (settings) SettingsDialog { settings = false }
    if (owner && me.owner) OwnerDialog { owner = false }
}

@Composable
private fun PersonCard(person: Person, myId: String, modifier: Modifier, open: () -> Unit) {
    Column(
        modifier.clip(CardShape).background(Surface1)
            .clickable(enabled = person.id != myId, onClick = open).padding(vertical = 20.dp, horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Avatar(person.id, person.name, person.hasPhoto, 80.dp, Room.speaking[person.id] == true)
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (person.owner) {
                Glyph(R.drawable.ic_crown, "Dono", Gold, 16.dp)
                Spacer(Modifier.width(4.dp))
            }
            Text(person.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (person.micMuted) {
                Spacer(Modifier.width(4.dp))
                Glyph(R.drawable.ic_mic_off, "Microfone desligado", Red, 16.dp)
            }
        }
        val status = when {
            person.recording -> "gravando áudio…"
            person.typing -> "digitando…"
            Room.mutedForMe[person.id] == true -> "silenciado para você"
            person.id == myId -> "você"
            else -> ""
        }
        Text(status, color = Muted, fontSize = 12.sp, textAlign = TextAlign.Center)
    }
}

@Composable
private fun Dock(onShare: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(10.dp).glass(32, false).padding(4.dp)) {
        val mic = if (Room.micMuted) Red else Green
        DockButton(if (Room.micMuted) R.drawable.ic_mic_off else R.drawable.ic_mic, "Microfone", mic) { Room.toggleMic() }
        val audio = if (Room.deafened) Red else Green
        DockButton(if (Room.deafened) R.drawable.ic_headphones_off else R.drawable.ic_headphones, "Áudio", audio) { Room.toggleDeafen() }
        DockButton(R.drawable.ic_monitor, "Tela", if (Room.sharing) Green else Ink, onClick = onShare)
        DockButton(R.drawable.ic_chat, "Chat", Ink, Room.unread) {
            Room.unread = 0
            Room.chatOpen = true
        }
        DockButton(R.drawable.ic_leave, "Sair", Red) { Room.leave() }
    }
}

@Composable
private fun RowScope.DockButton(icon: Int, label: String, tint: Color, badge: Int = 0, onClick: () -> Unit) {
    Column(
        Modifier.weight(1f).clip(CardShape).clickable(onClick = onClick).padding(vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box {
            Glyph(icon, label, tint)
            if (badge > 0) Text(
                if (badge > 9) "+9" else "$badge",
                Modifier.align(Alignment.TopEnd).offset(x = 10.dp, y = (-6).dp).background(Red, CircleShape).padding(horizontal = 4.dp),
                color = Color.White, fontSize = 9.sp, lineHeight = 13.sp,
            )
        }
        Text(label, color = Muted, fontSize = 10.sp, maxLines = 1)
    }
}
