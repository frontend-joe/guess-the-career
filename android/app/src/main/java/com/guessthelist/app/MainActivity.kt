package com.guessthelist.app

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel

class MainActivity : ComponentActivity() {

    // Asked up front and answered before anything touches the camera. iOS
    // taught this the hard way: enabling a track before the prompt is answered
    // fails on a first run and then looks fine for ever after, because the
    // second run is already granted.
    private val permissions = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { }

    // A code pulled out of an invite link and not yet used. The lobby reads
    // it, so a link lands you on "type your name" rather than joining under
    // whatever name happened to be in the field.
    private val pendingInvite = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Edge to edge, so the IME inset is actually reported to Compose
        // rather than being consumed by the decor view. safeDrawingPadding on
        // the root includes that inset, which is what makes the layout
        // compress as the keyboard comes up instead of hiding behind it.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // Before the first notification can be drawn, and creating it twice
        // is a no-op.
        Push.ensureChannel(this)
        pendingInvite.value = inviteCode(intent)
        // Three permission prompts are no way to meet a game, so somebody
        // being introduced to it is asked at the end of the introduction.
        if (!RoomViewModel.onboardingDue(this)) askPermissions()

        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize()) { Root(pendingInvite, ::askPermissions) }
            }
        }
    }

    private fun askPermissions() {
        // POST_NOTIFICATIONS only arrived in API 33, and asking for a
        // permission the platform has never heard of is an immediate denial
        // rather than a no-op. It is for the in-a-game notification; refusing
        // it hides that notification and changes nothing else.
        val wanted = buildList {
            add(Manifest.permission.CAMERA)
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        permissions.launch(wanted.toTypedArray())
    }

    // A link tapped while the app is already open arrives here instead, and
    // the activity keeps serving its original intent unless told otherwise.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        inviteCode(intent)?.let { pendingInvite.value = it }
    }

    /// A code to join, from either of the two ways one arrives.
    ///
    /// A tapped LINK brings https://guessthelist.xyz/join/<CODE> as the
    /// intent's data. A tapped NOTIFICATION brings the code as an extra
    /// instead, because the notification was built from an FCM payload and
    /// never had a URL. Both end up in the same place, which is the point:
    /// there is one way into a room and this is not a second one.
    ///
    /// Anything else is ignored rather than guessed at.
    private fun inviteCode(intent: Intent?): String? {
        if (intent == null) return null
        val fromNotification = intent.getStringExtra(Push.CODE_KEY)
        if (fromNotification != null) {
            return clean(fromNotification)
        }
        val segments = intent.data?.pathSegments ?: return null
        if (segments.size < 2 || segments[0] != "join") return null
        return clean(segments[1])
    }

    private fun clean(code: String): String? =
        code.uppercase().filter { it.isLetterOrDigit() }.ifEmpty { null }
}

@Composable
private fun Root(
    invite: MutableState<String?>,
    askPermissions: () -> Unit,
    model: RoomViewModel = viewModel(),
) {
    val pending = invite.value
    val context = LocalContext.current
    // Somebody who tapped a mate's link is here to join that game, not to be
    // taught how to host one.
    LaunchedEffect(pending) {
        if (pending != null && model.showingOnboarding) {
            askPermissions()
            model.closeOnboarding(seen = false)
        }
    }
    // An invite is a move, not a notification.
    //
    // Only the lobby reads a pending code, so a link tapped while you were in a
    // room went nowhere at all — you sat in the old game wondering why the link
    // was broken. That is at its worst in the one case it matters most: the
    // room you are in has stopped working and somebody has sent you a new one,
    // which is the whole reason they sent it.
    LaunchedEffect(pending, model.inRoom) {
        if (pending == null || !model.inRoom) return@LaunchedEffect
        // A link to the room you are already in stays a no-op, because that is
        // what tapping your own invite should do.
        if (pending == model.state?.code) {
            invite.value = null
            return@LaunchedEffect
        }
        // A game they already have a seat in is switched to, and the one they
        // were looking at is put down rather than left. Leaving it used to be
        // how this worked, when there was only ever one.
        val held = SeatStore.all(context).firstOrNull { it.code == pending }
        if (held != null && model.open(held, quietly = true)) invite.value = null else model.putDownRoom()
    }
    // Ahead of the room, because its last step happens in one that already
    // exists: the invite cannot be shared before there is a room to share.
    when {
        model.showingOnboarding -> OnboardingScreen(model) {
            askPermissions()
            model.closeOnboarding()
        }
        // A different game is a different screen: half a guess typed at one
        // board has no business on the next.
        model.inRoom -> key(model.seat?.code) { RoomScreen(model) }
        else -> LobbyScreen(model, invite)
    }
}
