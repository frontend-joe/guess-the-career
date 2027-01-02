package com.guessthelist.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

// Hosting needs an account; joining needs a name and nothing else. That
// asymmetry is the product — asking the friend you are already on a call with
// to sign up is how you end up playing on your own.
@Composable
fun LobbyScreen(model: RoomViewModel, invite: MutableState<String?> = remember { mutableStateOf(null) }) {
    val context = LocalContext.current
    var code by remember { mutableStateOf("") }
    // The name this handset last played under. A guest has no account and
    // never will, so the phone itself is the login: whoever is holding it is
    // whoever held it last week.
    var displayName by remember { mutableStateOf(Push.displayName(context) ?: "") }
    // Whether this phone already knew its own name. Drives the wording and
    // nothing else: a returning guest is told the name is theirs to change,
    // rather than asked for one as though the app had never met them.
    var remembered by remember { mutableStateOf(!Push.displayName(context).isNullOrBlank()) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    // The host's name, and the one the server last confirmed. Two of them so
    // that saving can be skipped when nothing was typed. A signed-in host had
    // no way to change this at all — the name on their tile was whatever
    // their email started with, which for the only account that exists is
    // "admin".
    var hostName by remember { mutableStateOf("") }
    var savedHostName by remember { mutableStateOf("") }
    var rules by remember { mutableStateOf(GameRules()) }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current

    suspend fun joinNow(raw: String) {
        val name = raw.trim()
        // The access token is sent when there is one, which there is for a
        // host. A host who taps their own invite is joining the room they
        // already run, and without it the server cannot tell and seats them
        // twice.
        val joined = Api.joinRoom(
            code.trim(), name, Push.token(context), Push.secret(context), model.accessToken,
        )
        Push.adoptSecret(context, joined.deviceSecret)
        Push.noteDisplayName(context, name)
        remembered = true
        model.enter(joined)
    }

    fun run(body: suspend () -> Unit) {
        // Every button on this screen commits something, and a commit puts the
        // keyboard away — before the work, so the field is no longer focused
        // by the time signing in or creating a room recomposes around it.
        focus.clearFocus()
        busy = true
        model.error = null
        scope.launch {
            try { body() } catch (e: Exception) { model.error = Api.humanMessage(e) }
            busy = false
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            // Android 15 draws edge to edge by default, so without this the
            // title sits under the status bar.
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // An invite link fills the code in, and on a phone that already knows
        // its own name that is everything the join needed.
        LaunchedEffect(invite.value) {
            val invited = invite.value ?: return@LaunchedEffect
            // Before anything is read or cleared: this is where a notification
            // tap at launch overtook the sign-in refresh and the seat restore,
            // and joined as a stranger. If the restore lands us in a room, this
            // whole screen leaves composition and the effect is cancelled with
            // the invite still set, for Root to deal with.
            model.awaitLaunch()
            code = invited
            invite.value = null
            // Whatever went wrong with the last room is not news about this
            // link, so a fresh invite clears the slate it lands on.
            model.error = null
            // A known name plus a code is the whole of joining, so do it
            // rather than render a filled-in form and wait to be told twice.
            // The lobby is still here, with the error on it, if the code has
            // expired.
            //
            // Unless they have a seat in it already, which is opened rather
            // than joined again.
            val held = SeatStore.all(context).firstOrNull { it.code == invited }
            if (held != null && model.open(held, quietly = true)) return@LaunchedEffect
            val known = displayName.trim().ifEmpty { Push.displayName(context)?.trim().orEmpty() }
            if (known.isEmpty() || busy) return@LaunchedEffect
            displayName = known
            busy = true
            try { joinNow(known) } catch (e: Exception) { model.error = Api.humanMessage(e) }
            busy = false
        }

        // Whatever the server currently calls this host. Failure is silent on
        // purpose: not knowing the name yet is no reason to put a red line
        // across the lobby, and typing one in is the fix for both cases.
        LaunchedEffect(model.accessToken) {
            val token = model.accessToken ?: return@LaunchedEffect
            runCatching { Api.account(token).displayName }.getOrNull()?.let {
                hostName = it
                savedHostName = it
            }
        }

        Text("Football Tenable", style = MaterialTheme.typography.headlineMedium)

        LaunchedEffect(model.accessToken) { model.loadRooms() }
        if (model.rooms.isNotEmpty()) {
            Text("Your games", style = MaterialTheme.typography.titleMedium)
            RoomRows(model)
        }

        Text("Join a game", style = MaterialTheme.typography.titleMedium)
        OutlinedTextField(
            value = code,
            onValueChange = { code = it.uppercase() },
            label = { Text("Code") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = displayName,
            onValueChange = { displayName = it },
            label = { Text("Your name") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        if (remembered) {
            Text(
                "This phone remembers you. Change it here if you want a different name on your card.",
                style = MaterialTheme.typography.bodySmall,
                color = Color(0xFF9AA0A6),
            )
        }
        Button(
            onClick = { run { joinNow(displayName) } },
            enabled = !busy && code.isNotBlank() && displayName.isNotBlank(),
        ) { Text("Join") }

        Text("Host a game", style = MaterialTheme.typography.titleMedium)
        if (model.accessToken == null) {
            OutlinedTextField(
                value = email,
                onValueChange = { email = it },
                label = { Text("Email") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = password,
                onValueChange = { password = it },
                label = { Text("Password") },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
            )
            Button(
                onClick = {
                    run {
                        // Both halves, through the model: the refresh token
                        // is what makes this sign-in survive the app being
                        // killed, and a host whose sign-in does not survive
                        // comes back to their own room as a guest.
                        model.signedIn(Api.signIn(email.trim(), password))
                        password = ""
                    }
                },
                enabled = !busy && email.isNotBlank() && password.isNotEmpty(),
            ) { Text("Sign in") }
        } else {
            // Editable, and saved on the way into the room rather than behind
            // a Save button: the only moment anybody cares what their name is,
            // is the moment before everybody else can see it.
            OutlinedTextField(
                value = hostName,
                onValueChange = { hostName = it },
                label = { Text("Your name") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            // How the game is played. Decided here because it cannot be decided
            // later: with video off nobody dials LiveKit at all, and turning
            // it on mid-game would mean reconnecting everybody.
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                listOf(MODE_COLLABORATE to "Collaborate", MODE_TURNS to "Take turns")
                    .forEachIndexed { i, (mode, label) ->
                        SegmentedButton(
                            selected = rules.mode == mode,
                            onClick = { rules = rules.copy(mode = mode) },
                            shape = SegmentedButtonDefaults.itemShape(i, 2),
                        ) { Text(label) }
                    }
            }
            Note(rules.modeDetail)
            Text("Lives")
            LivesPicker(rules.lives) { rules = rules.copy(lives = it) }
            Note(rules.livesDetail)
            Text("Players born")
            BirthYearPicker(rules.bornFrom) { rules = rules.copy(bornFrom = it) }
            Note(rules.bornDetail)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Video call")
                Switch(checked = rules.video, onCheckedChange = { rules = rules.copy(video = it) })
            }
            Note(
                if (rules.video) "Everyone sees and hears each other."
                else "No camera or microphone \u2014 just the board and the guesses.",
            )
            Note("None of this can be changed once the game is created.")
            Button(
                onClick = {
                    run {
                        val token = model.accessToken!!
                        // Before the room, not after: createRoom snapshots the
                        // name onto the participant row, and a rename landing
                        // a moment later would leave the host sitting under
                        // the old one for the whole game.
                        val name = hostName.trim()
                        if (name.isNotEmpty() && name != savedHostName) {
                            Api.setDisplayName(name, token)
                            savedHostName = name
                            // So the push registry can say which phone this
                            // is, the same as the guest path does on join.
                            Push.noteDisplayName(context, name)
                        }
                        // The push token goes out WITH the create, so the
                        // server knows which phone the host is on before it
                        // sends the invite that must skip it.
                        val joined = Api.createRoom(token, Push.token(context), rules, Push.secret(context))
                        Push.adoptSecret(context, joined.deviceSecret)
                        model.enter(joined)
                    }
                },
                enabled = !busy && hostName.isNotBlank(),
            ) { Text("Create a room") }
        }

        TextButton(onClick = { model.openOnboarding() }) { Text("How it works") }
        var notifying by remember { mutableStateOf(false) }
        TextButton(onClick = { notifying = true }) { Text("Notifications") }
        if (notifying) NotificationSettingsDialog { notifying = false }

        model.error?.let { Text(it, color = Color(0xFFFF6B6B)) }
    }
}

@Composable
private fun Note(text: String) =
    Text(text, style = MaterialTheme.typography.bodySmall, color = Color(0xFF9AA0A6))
