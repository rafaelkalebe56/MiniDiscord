package app.minidiscord

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import java.io.ByteArrayOutputStream

@Composable
fun MenuItem(icon: Int, label: String, tint: Color = Ink, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(icon, null, tint, 20.dp)
        Spacer(Modifier.width(12.dp))
        Text(label, color = tint)
    }
}

@Composable
private fun Confirm(title: String, text: String, action: String, confirm: () -> Unit, close: () -> Unit) {
    AlertDialog(
        onDismissRequest = close, title = { Text(title) }, text = { Text(text) },
        confirmButton = { TextButton({ confirm(); close() }) { Text(action, color = Red) } },
        dismissButton = { TextButton(close) { Text("Cancelar") } },
    )
}

private fun target(id: String) = JSONObject().put("user_id", id)

@Composable
fun PersonDialog(person: Person, close: () -> Unit) {
    var ask by remember { mutableStateOf("") }
    val volume = Room.volumes[person.id] ?: 1f
    val muted = Room.mutedForMe[person.id] == true
    AlertDialog(
        onDismissRequest = close,
        title = { Text(person.name) },
        text = {
            Column {
                Text("Volume: ${(volume * 100).toInt()}%", color = Muted)
                Slider(volume, { Room.setVolume(person.id, it) }, valueRange = 0f..1f)
                MenuItem(
                    if (muted) R.drawable.ic_volume else R.drawable.ic_headphones_off,
                    if (muted) "Voltar a ouvir" else "Silenciar para mim",
                ) { Room.toggleMutedForMe(person.id) }
                if (Room.me?.owner == true && !person.owner) {
                    MenuItem(
                        if (person.forceMuted) R.drawable.ic_unmute_all else R.drawable.ic_mute_all,
                        if (person.forceMuted) "Liberar microfone" else "Silenciar para todos", Red,
                    ) { Room.admin("mute", target(person.id).put("on", !person.forceMuted)) }
                    MenuItem(R.drawable.ic_kick, "Tirar da chamada", Red) { ask = "kick" }
                    MenuItem(R.drawable.ic_ban, "Banir", Red) { ask = "ban" }
                }
            }
        },
        confirmButton = { TextButton(close) { Text("Fechar") } },
    )
    if (ask == "kick") {
        Confirm("Tirar ${person.name}?", "A pessoa pode voltar quando quiser.", "Tirar", {
            Room.admin("kick", target(person.id))
            close()
        }) { ask = "" }
    }
    if (ask == "ban") {
        AlertDialog(
            onDismissRequest = { ask = "" },
            title = { Text("Banir ${person.name}?") },
            text = {
                Column {
                    Text("Também é possível bloquear a criação de novas contas por este aparelho e rede.")
                    MenuItem(R.drawable.ic_ban, "Banir e bloquear novas contas", Red) {
                        Room.admin("ban", target(person.id).put("block_new", true))
                        close()
                    }
                    MenuItem(R.drawable.ic_ban, "Só banir esta conta", Red) {
                        Room.admin("ban", target(person.id).put("block_new", false))
                        close()
                    }
                }
            },
            confirmButton = { TextButton({ ask = "" }) { Text("Cancelar") } },
        )
    }
}

private fun jpeg(context: android.content.Context, uri: Uri): ByteArray? {
    val bitmap: Bitmap = if (Build.VERSION.SDK_INT >= 28) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetSampleSize(maxOf(1, minOf(info.size.width, info.size.height) / 512))
        }
    } else {
        context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = 4 })
        } ?: return null
    }
    val output = ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.JPEG, 85, output)
    return output.toByteArray()
}

@Composable
fun SettingsDialog(close: () -> Unit) {
    val me = Room.me ?: return
    val context = LocalContext.current
    var name by remember { mutableStateOf(me.name) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) Room.launch {
            val bytes = jpeg(context, uri)
            if (bytes != null) Room.setPhoto(bytes)
        }
    }
    Page("Ajustes", close) {
        var focus by remember { mutableStateOf(Denoiser.enabled) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Redução de ruído", Modifier.weight(1f))
            Switch(focus, { on -> focus = on; Room.rtc.setDenoise(on) })
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Avatar(me.id, me.name, me.hasPhoto, 64.dp)
            Spacer(Modifier.width(12.dp))
            Column {
                GlassButton("Trocar foto", Modifier.width(190.dp)) { pick.launch("image/*") }
                if (me.hasPhoto) {
                    Spacer(Modifier.height(8.dp))
                    GlassButton("Remover foto", Modifier.width(190.dp), strong = false) { Room.setPhoto(null) }
                }
            }
        }
        OutlinedTextField(name, { if (it.length <= 15) name = it }, label = { Text("Nome") }, singleLine = true)
        TextButton({ Room.rename(name) }, enabled = name.isNotEmpty() && name != me.name) { Text("Salvar nome") }
        GlassButton("Sair da conta", icon = R.drawable.ic_leave) {
            close()
            Room.logout()
        }
    }
}

private data class Account(val id: String, val name: String, val banned: Boolean, val hasPhoto: Boolean, val created: Double, val bannedAt: Double)

@Composable
fun OwnerDialog(close: () -> Unit) {
    var version by remember { mutableStateOf(0) }
    var locked by remember { mutableStateOf(false) }
    var effect by remember { mutableStateOf(true) }
    var accounts by remember { mutableStateOf(listOf<Account>()) }
    var deleting by remember { mutableStateOf<Account?>(null) }
    LaunchedEffect(version) {
        try {
            val data = Api.get("/api/admin/panel")
            locked = data.optBoolean("locked")
            effect = data.optBoolean("entry_effect", true)
            val list = data.getJSONArray("accounts")
            accounts = (0 until list.length()).map {
                val item = list.getJSONObject(it)
                Account(item.getString("id"), item.getString("name"), !item.isNull("banned_at"), item.optBoolean("has_photo"),
                    item.optDouble("created_at", 0.0), item.optDouble("banned_at", 0.0))
            }
        } catch (error: java.io.IOException) {
            Room.toast(error.message ?: "Não foi possível abrir o painel.")
        }
    }
    val reload = { version++; Unit }
    Page("Painel do dono", close) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(if (locked) R.drawable.ic_lock_room else R.drawable.ic_unlock_room, null, Red)
            Text("  Sala trancada", Modifier.weight(1f))
            Switch(locked, { on -> locked = on; Room.admin("lock", JSONObject().put("on", on), reload) })
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(R.drawable.ic_effect, null, Red)
            Text("  Efeito de entrada", Modifier.weight(1f))
            Switch(effect, { on -> effect = on; Room.admin("effect", JSONObject().put("on", on), reload) })
        }
        Spacer(Modifier.height(12.dp))
        GlassButton("Silenciar todos", icon = R.drawable.ic_mute_all) { Room.muteAll(true) }
        GlassButton("Liberar todos", strong = false, icon = R.drawable.ic_unmute_all) { Room.muteAll(false) }
        Section("Contas registradas", R.drawable.ic_accounts, accounts, false, reload) { deleting = it }
        Section("Banidos", R.drawable.ic_bans, accounts.filter { it.banned }, true, reload) { deleting = it }
    }
    deleting?.let { account ->
        Confirm("Excluir ${account.name}?", "As mensagens da conta também são apagadas.", "Excluir", {
            Room.admin("delete", target(account.id), reload)
        }) { deleting = null }
    }
}

private fun date(seconds: Double): String =
    java.text.SimpleDateFormat("dd/MM/yy HH:mm", java.util.Locale("pt", "BR")).format(java.util.Date((seconds * 1000).toLong()))

@Composable
private fun Section(title: String, icon: Int, list: List<Account>, bans: Boolean, reload: () -> Unit, delete: (Account) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().clickable { open = !open }.padding(vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Glyph(icon, null, Ink)
        Text("  $title (${list.size})", Modifier.weight(1f))
        Text(if (open) "v" else ">", color = Muted)
    }
    if (!open) return
    if (list.isEmpty()) Text("Ninguém por aqui.", color = Muted)
    list.forEach { account ->
        Row(Modifier.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Avatar(account.id, account.name, account.hasPhoto, 36.dp)
            Column(Modifier.weight(1f).padding(start = 8.dp)) {
                Text(account.name, maxLines = 1)
                Text(
                    if (bans) "Banido em ${date(account.bannedAt)}" else "Criada em ${date(account.created)}",
                    color = Muted, fontSize = 11.sp,
                )
            }
            IconButton({
                if (account.banned) Room.admin("unban", target(account.id), reload)
                else Room.admin("ban", target(account.id).put("block_new", false), reload)
            }) {
                if (account.banned) Glyph(R.drawable.ic_unmute_ban, "Desbanir", Green)
                else Glyph(R.drawable.ic_ban, "Banir", Red)
            }
            if (!bans) IconButton({ delete(account) }) { Glyph(R.drawable.ic_delete_user, "Excluir conta", Red) }
        }
    }
}
