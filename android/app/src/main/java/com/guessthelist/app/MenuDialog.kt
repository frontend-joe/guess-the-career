package com.guessthelist.app

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val Quiet = Color(0xFF9AA0A6)

/** The burger menu: which game is on screen, and what this phone is told
 *  about. The mirror of iOS's MenuSheet. */
@Composable
internal fun MenuDialog(model: RoomViewModel, onDismiss: () -> Unit) {
    var notifying by remember { mutableStateOf(false) }
    if (notifying) return NotificationSettingsDialog(onDismiss)

    LaunchedEffect(Unit) { model.loadRooms() }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Menu") },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("Your games", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Quiet)
                RoomRows(model, onOpened = onDismiss)
                MenuRow(Icons.Filled.Add, "Start or join another") { onDismiss(); model.putDownRoom() }
                HorizontalDivider(Modifier.padding(vertical = 6.dp))
                MenuRow(Icons.Filled.Notifications, "Notifications") { notifying = true }
                model.error?.let { Text(it, color = Color(0xFFFF6B6B), fontSize = 13.sp) }
            }
        },
    )
}

@Composable
private fun MenuRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = Color.White)
        Text(label, fontSize = 16.sp, color = Color.White)
    }
}

/** Every game this person is in. Tapping one puts it on screen; none of them
 *  is left by looking at another. */
@Composable
internal fun RoomRows(model: RoomViewModel, onOpened: () -> Unit = {}) {
    val scope = rememberCoroutineScope()
    var opening by remember { mutableStateOf<String?>(null) }
    Column {
        model.rooms.forEach { room ->
            val current = room.code == model.seat?.code
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable(enabled = opening == null, role = Role.Button) {
                        if (current) return@clickable onOpened()
                        opening = room.code
                        scope.launch {
                            if (model.open(room.seat)) onOpened()
                            opening = null
                        }
                    }
                    .semantics { selected = current }
                    .heightIn(min = 52.dp)
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(room.title, fontSize = 16.sp, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(room.detail, fontSize = 12.sp, color = Quiet, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                if (opening == room.code) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                } else if (room.yourTurn) {
                    Text(
                        "Your turn",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.Black,
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(GreenTop)
                            .padding(horizontal = 9.dp, vertical = 4.dp),
                    )
                }
                if (current) Icon(Icons.Filled.Check, contentDescription = null, tint = GreenTop)
            }
        }
    }
}

/** Which notifications this phone gets, one switch a kind. */
@Composable
internal fun NotificationSettingsDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var settings by remember { mutableStateOf<PushSettings?>(null) }
    var allowed by remember { mutableStateOf(true) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    // Again on coming back, because the trip to the system's settings is the
    // one thing here that happens somewhere else.
    var visit by remember { mutableIntStateOf(0) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { visit++ }

    LaunchedEffect(visit) {
        allowed = NotificationManagerCompat.from(context).areNotificationsEnabled()
        error = null
        Push.secret(context)?.let { secret ->
            try {
                settings = Api.pushSettings(secret)
            } catch (e: CancellationException) {
                // Overtaken by the next visit, which is not a failure.
                throw e
            } catch (e: Exception) {
                error = Api.humanMessage(e)
            }
        }
        loading = false
    }

    /** The switch has already moved. What comes back is the truth, and if
     *  nothing does, the switch goes back to where it was. */
    fun save(now: PushSettings, change: suspend (String) -> PushSettings) {
        val secret = Push.secret(context) ?: return
        val before = settings
        settings = now
        error = null
        scope.launch {
            try {
                settings = change(secret)
            } catch (e: Exception) {
                settings = before
                error = Api.humanMessage(e)
            }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Notifications") },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (!allowed) {
                    Text(
                        "Notifications are off for Tenable on this phone, so nothing below will arrive.",
                        fontSize = 13.sp, color = Quiet,
                    )
                    TextButton(onClick = {
                        context.startActivity(
                            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
                        )
                    }) { Text("Turn on in Settings") }
                }
                val now = settings
                if (now != null) {
                    SwitchRow("Allow notifications", null, !now.muted) { on ->
                        save(now.copy(muted = !on)) { Api.pushSettings(it, muted = !on) }
                    }
                    HorizontalDivider()
                    now.groups.forEach { group ->
                        SwitchRow(group.label, group.detail, group.on, enabled = !now.muted) { on ->
                            save(now.copy(groups = now.groups.map { if (it.key == group.key) it.copy(on = on) else it })) {
                                Api.pushSettings(it, group = group.key, on = on)
                            }
                        }
                    }
                } else if (loading) {
                    CircularProgressIndicator(Modifier.padding(16.dp).align(Alignment.CenterHorizontally))
                } else if (error == null) {
                    Text(
                        "Start or join a game with notifications on, and you can choose what you hear about here.",
                        fontSize = 14.sp, color = Quiet,
                    )
                }
                error?.let { Text(it, color = Color(0xFFFF6B6B), fontSize = 13.sp) }
            }
        },
    )
}

@Composable
private fun SwitchRow(
    label: String, detail: String?, on: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.4f)
            .toggleable(on, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, fontSize = 15.sp, color = Color.White)
            detail?.let { Text(it, fontSize = 12.sp, color = Quiet) }
        }
        Switch(checked = on, onCheckedChange = null, enabled = enabled)
    }
}
