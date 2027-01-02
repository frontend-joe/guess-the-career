package com.guessthelist.app

import android.content.Context
import android.content.Intent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PersonRemove
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.VideocamOff
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import io.livekit.android.compose.ui.VideoTrackView
import io.livekit.android.room.participant.LocalParticipant
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoTrack
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.sin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Every control in the room is this across, so the row reads as one set of
 *  controls rather than a line of differently-sized things. 44, which is the
 *  platform minimum target and not a coincidence: these are tapped one-handed,
 *  mid-sentence, by somebody looking at the board rather than at their thumb.
 *  It was 42 and two dp under the line. */
private val CONTROL = 44.dp

// The podcast composition, live: board over the top two thirds, faces across
// the bottom third. Playing layout and recorded layout stay the same, so the
// shape of the video is tested every time anyone plays rather than discovered
// when the compositor is written.
@Composable
fun RoomScreen(model: RoomViewModel) {
    // The call carries on off screen — see CallService — but the camera
    // cannot, so it is put away and found again rather than left publishing
    // frames the system stopped delivering.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { model.onEnterBackground() }
    LifecycleEventEffect(Lifecycle.Event.ON_START) { model.onEnterForeground() }

    var guess by remember { mutableStateOf("") }
    var picking by remember { mutableStateOf(false) }
    var confirmingGiveUp by remember { mutableStateOf(false) }
    var showingActions by remember { mutableStateOf(false) }
    var showingHistory by remember { mutableStateOf(false) }
    var showingMenu by remember { mutableStateOf(false) }
    var lookingUp by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    // Slide the whole room up by exactly the keyboard's height, keeping every
    // part of it the size and shape it already was. Compose animates this inset
    // in step with the IME, so the movement rides the keyboard's own animation
    // rather than chasing it. systemBars rather than safeDrawing deliberately:
    // safeDrawing includes the IME, which would pad and offset for the same
    // keyboard twice.
    val imeBottom = WindowInsets.ime.getBottom(LocalDensity.current)
    Column(
        modifier = Modifier
            .fillMaxSize()
            .offset { IntOffset(0, -imeBottom) }
            .background(Color(0xFF0A0A0C))
            // Swipe down ANYWHERE to put the keyboard away, not just on the
            // field. With the keyboard up the field is a strip at the bottom
            // and the board is the part you are looking at, so that is where
            // the hand already is. On the root, so a child with a gesture of
            // its own still wins: the guess feed scrolls sideways and a tile's
            // long press still opens its menu.
            .pointerInput(Unit) {
                detectVerticalDragGestures { _, dragAmount ->
                    if (dragAmount > 6f) keyboard?.hide()
                }
            }
            .windowInsetsPadding(WindowInsets.systemBars),
    ) {

        // Nothing but the occasional video note, so it takes no space at all
        // unless it has something to say. An empty bar across the top was
        // costing the board a row of its own height.
        model.videoNote?.let {
            Text(
                it,
                fontSize = 11.sp,
                color = Color(0xFFFBBF24),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
            )
        }

        // The question, where the web game puts it: across the top, above the
        // board, so it is readable without looking past the pyramid.

        Box(modifier = Modifier.weight(2f).fillMaxWidth()) {
            BoardSection(model)

            // Over the board, not in the question band: the guess toast
            // already owns that strip and the two can land in the same
            // second. One name taking several answers is the one thing
            // worth covering the board for.
            SweepBannerView(model, Modifier.align(Alignment.Center))

            // The same strip, for the same reason, and the two cannot collide:
            // a sweep is several names the database already had, a discovery
            // is one it did not.
            DiscoveryBannerView(model, Modifier.align(Alignment.Center))

            // The mirror of the history button, in the corner the pyramid
            // leaves empty on the other side. Things about YOU live behind
            // this one — your games, your notifications — and things about
            // this game stay behind the dots at the bottom.
            IconButton(
                onClick = { showingMenu = true },
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(start = 10.dp, top = 6.dp)
                    .size(CONTROL)
                    .background(Color(0x1AFFFFFF), CircleShape),
            ) {
                Icon(
                    Icons.Filled.Menu,
                    contentDescription = "Menu",
                    tint = Color.White,
                    modifier = Modifier.size(18.dp),
                )
            }

            // History, floating in the board's top-right corner.
            //
            // Not in a bar: a bar costs the board its height whether anybody
            // is looking at this button or not, and the board is the only
            // thing on screen that can use more space. Safe to float here —
            // the top row of the pyramid is 56% of the width and centred, so
            // the corner it sits in is 22% of the screen the board was never
            // going to use.
            //
            // The same button as everything in the footer, at the same 44dp.
            // The one control above the board should not also be the only
            // one you have to aim at.
            IconButton(
                onClick = { showingHistory = true },
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(end = 10.dp, top = 6.dp)
                    .size(CONTROL)
                    .background(Color(0x1AFFFFFF), CircleShape),
            ) {
                Icon(
                    Icons.Filled.History,
                    contentDescription = "Round history",
                    tint = Color.White,
                    modifier = Modifier.size(18.dp),
                )
            }
        }

        // Under the board, not over it: the question is what the board is an
        // answer to, and reading downwards from the pyramid to the words puts
        // them in that order.
        // Later siblings draw over earlier ones, so the zIndex keeps a toast
        // taller than the band from being clipped by the faces below it.
        Box(Modifier.fillMaxWidth().zIndex(1f)) {
        model.round?.let { round ->
            Text(
                round.board.title,
                fontSize = 15.sp,
                fontFamily = AppFonts.Display,
                color = Color.White,
                textAlign = TextAlign.Center,
                // No band behind it. The question sat on a lighter surface to
                // separate it from the board and the faces, and all that
                // actually separated was the colour: a grey stripe across the
                // middle of the screen. The spacing says the same thing more
                // quietly, and the board gets the whole background back.
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color(0xFF0A0A0C))
                    .padding(horizontal = 14.dp, vertical = 12.dp),
            )
        }

            // The near miss lands ON the question, which is the line everyone
            // is already looking at between guesses — and it covers the one
            // thing it is safe to cover for three seconds.
            GuessToastView(model.guessToast, Modifier.align(Alignment.Center))
        }

        RoundStatusLine(model)

        // Choosing, starting and ending a round are the host's calls.
        // Guessing is not — the bar below is everyone's.
        // Only what you need BEFORE a round: pick one, start it. It goes away
        // once the round is live, because by then there is nothing left to set
        // up — everything you can still do lives in the one row at the bottom.
        if (model.isHost && model.round?.isLive != true) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(onClick = { picking = true }) { Text("Choose round") }
                Button(
                    onClick = { model.startRound() },
                    enabled = model.pendingInstanceId != null,
                ) { Text("Start") }
                Box(Modifier.weight(1f))
            }
        }


        // Faces and chat share the bottom third rather than splitting it:
        // chat is there for the player whose camera or microphone has failed,
        // which is precisely when their tile is worth nothing anyway.
        // Faces only, for now. The Video/Chat tabs are off while the call is
        // the thing being tested — chat was built for the player whose camera
        // or microphone has failed, and a tab bar costs the faces vertical
        // space in every game where nothing has failed. ChatPanel and its
        // endpoint are untouched, so this is one line away from coming back.
        //
        // A third of the screen, always — in a game that has faces in it. A
        // room created without video has none, and reserving a third of the
        // screen for an empty grid would be the app showing you the feature
        // you turned off. The players band takes only the height its own
        // cards need and the board keeps the rest; it is the only thing on
        // screen that can use more of it.
        if (model.videoEnabled) {
            Box(modifier = Modifier.weight(1f).fillMaxWidth().background(Color(0xFF0A0C10))) {
                VideoGrid(model)
            }
        } else {
            PlayersBand(model)
        }

        // Under the faces, because that is the order of the recording: board,
        // then who is playing, then what they said. It costs the board 50dp
        // and earns the only record of the wrong answers anybody will see.
        // The typing bubble floats on the feed rather than taking a row of
        // its own, so it costs the board no height when nobody is typing —
        // which is most of the time.
        // Everything below the faces is one panel: the guesses, the host's
        // override, and the controls. Grouped because the typing tab rises
        // from behind the whole of it — the panel's own background is what
        // hides the tab until it has cleared the top edge, so it slides out
        // rather than fading in on top.
        GuessFeed(model)

        // Errors only. A verdict used to live here too, which meant a line of
        // text saying "hit" sat above a board that had just turned a row
        // green — the same news, twice, in the worse place.
        model.error?.let {
            Text(
                it,
                fontSize = 11.sp,
                color = Color(0xFFFF6B6B),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
            )
        }

        // "Count it anyway" — the host overruling the list on a borderline
        // answer. Some rounds are judgement, not fact: there is no authority on
        // the excuses for being late to work, so the list is a dozen good ones
        // and the host decides the rest. It sits above the controls rather than
        // in the toast, because the toast goes away on its own and this is a
        // decision somebody has to make.
        model.rejectedGuess?.takeIf { model.round?.isLive == true }?.let { rejected ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color.White.copy(alpha = 0.08f))
                    .padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "\u201C$rejected\u201D",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                    maxLines = 1,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { model.allowRejectedGuess() }) {
                    Text("Count it", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Color(0xFF4ADE80))
                }
                IconButton(onClick = { model.dismissRejectedGuess() }) {
                    Icon(
                        Icons.Filled.Close,
                        contentDescription = "Leave it off the board",
                        tint = Color.White.copy(alpha = 0.6f),
                    )
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // The same two icons iOS shows, and the same colour discipline:
            // red means either "this is off" or "this ends something", and
            // everything else is plain white. The row used to carry red, red,
            // grey, red and blue at once, which gave the eye no hierarchy.
            //
            // Only where there is a call to be heard on. Leaving them in a
            // video-off game would be two buttons that cannot work, and the
            // honest answer to "why is my mic dead" is that this game never
            // had one.
            if (model.videoEnabled) {
            IconButton(
                onClick = { scope.launch { model.setMicrophone(!model.micOn) } },
                enabled = !model.micBusy,
                modifier = Modifier.size(CONTROL),
            ) {
                // The tap has to land on the button straight away. What follows
                // it — a reconnect, a publish — takes long enough that an
                // unchanged icon reads as a button that did nothing, which is
                // what made these two feel sticky and invited the second and
                // third tap.
                if (model.micBusy) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = Color.White,
                    )
                } else {
                    Icon(
                        if (model.micOn) Icons.Filled.Mic else Icons.Filled.MicOff,
                        contentDescription = if (model.micOn) "Mute" else "Unmute",
                        tint = if (model.micOn) Color.White else Color(0xFFFF6B6B),
                    )
                }
            }
            IconButton(
                onClick = { scope.launch { model.setCamera(!model.cameraOn) } },
                enabled = !model.cameraBusy,
                modifier = Modifier.size(CONTROL),
            ) {
                if (model.cameraBusy) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = Color.White,
                    )
                } else {
                    Icon(
                        if (model.cameraOn) Icons.Filled.Videocam else Icons.Filled.VideocamOff,
                        contentDescription = if (model.cameraOn) "Turn camera off" else "Turn camera on",
                        tint = if (model.cameraOn) Color.White else Color(0xFFFF6B6B),
                    )
                }
            }
            }
            // Everyone types, and the field takes the space the controls do
            // not — instead of sitting on a row of its own under an
            // almost-empty one.
            val live = model.canGuess
            val canSend = live && guess.isNotBlank()
            // Matched to iOS's GlassField, value for value: the same 42pt
            // capsule, the same 0.10 fill, and the same hairline on the edge —
            // light catching the material, and the cheapest honest imitation
            // of one. Android was a shade darker with no edge at all, which
            // read as a hole in the bar rather than a control on it.
            val fieldShape = RoundedCornerShape(21.dp)
            Row(
                modifier = Modifier
                    .weight(1f)
                    .height(CONTROL)
                    .clip(fieldShape)
                    .background(Color.White.copy(alpha = 0.10f))
                    .border(0.5.dp, Color.White.copy(alpha = 0.12f), fieldShape),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicTextField(
                    value = guess,
                    onValueChange = { guess = it; model.noteTyping(it) },
                    enabled = live,
                    singleLine = true,
                    textStyle = TextStyle(color = Color.White, fontSize = 15.sp),
                    cursorBrush = SolidColor(Color.White),
                    // The keyboard's action key sends, the same as iOS. It was
                    // a tick that did nothing, which makes the most obvious
                    // button on screen the one that does not work.
                    keyboardOptions = KeyboardOptions(
                        imeAction = ImeAction.Send,
                        capitalization = KeyboardCapitalization.Words,
                        autoCorrectEnabled = false,
                    ),
                    keyboardActions = KeyboardActions(
                        onSend = {
                            val raw = guess.trim()
                            if (raw.isNotEmpty()) { model.guess(raw); guess = "" }
                        },
                    ),
                    modifier = Modifier.weight(1f).padding(start = 14.dp),
                    decorationBox = { inner ->
                        if (guess.isEmpty()) {
                            Text(
                                // Says why the box is not taking a guess, on
                                // the box itself.
                                if (model.round?.isLive != true || model.canGuess) "Your guess…"
                                else if (model.livesLeft == 0) "Out of lives"
                                else model.turnLabel ?: "Your guess…",
                                color = Color.Gray, fontSize = 15.sp, maxLines = 1,
                            )
                        }
                        inner()
                    },
                )
                // Not an IconButton. That applies its own 40dp state-layer
                // size AFTER the modifier it is handed, so the background set
                // here drew at 40dp inside a 42dp field — a white disc that
                // swallowed the whole box. A plain Box takes the size it is
                // given, which is what iOS's 28pt disc needs.
                //
                // The tap target is the 36dp box around it rather than the
                // disc itself, so it stays reachable at the size it looks.
                Box(
                    Modifier
                        .padding(end = 5.dp)
                        .size(36.dp)
                        .clickable(
                            enabled = canSend,
                            indication = null,
                            interactionSource = remember { MutableInteractionSource() },
                        ) {
                            val raw = guess.trim()
                            if (raw.isNotEmpty()) { model.guess(raw); guess = "" }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(if (canSend) Color.White else Color.White.copy(alpha = 0.12f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Filled.ArrowUpward,
                            contentDescription = "Submit guess",
                            tint = if (canSend) Color.Black else Color.White.copy(alpha = 0.35f),
                            modifier = Modifier.size(14.dp),
                        )
                    }
                }
            }

            // Everything else is behind one button. Mute and camera are the
            // two you reach for mid-sentence and they stay out here; the rest
            // are things you do once a game, and four labelled buttons
            // competing for a phone's width meant every one of them was
            // cramped.
            Box {
                IconButton(
                    onClick = { showingActions = true },
                    modifier = Modifier.size(CONTROL),
                ) {
                    Icon(
                        Icons.Filled.MoreVert,
                        contentDescription = "More options",
                        tint = Color.White,
                    )
                }
                DropdownMenu(
                    expanded = showingActions,
                    onDismissRequest = { showingActions = false },
                    containerColor = Color(0xFF2C2C2E),
                ) {
                    if (model.isHost && model.round?.isLive == true) {
                        ActionRow(Icons.Filled.Flag, "Give up") {
                            confirmingGiveUp = true; showingActions = false
                        }
                        if (model.takingTurns) {
                            ActionRow(Icons.Filled.SkipNext, "Skip this turn") {
                                model.skipTurn(); showingActions = false
                            }
                        }
                    }
                    // Everybody, host or not, live round or not. Checking
                    // a name before you say it is the whole point, and the
                    // person who most needs to is the one who is not sure
                    // enough to shout.
                    ActionRow(Icons.Filled.Search, "Look up player") {
                        lookingUp = true; showingActions = false
                    }
                    if (model.isHost) {
                        ActionRow(Icons.Filled.Share, "Share invite") {
                            shareInvite(context, model.state?.code); showingActions = false
                        }
                    }
                    ActionRow(Icons.AutoMirrored.Filled.Logout, "Leave") {
                        model.leave(); showingActions = false
                    }
                    if (model.isHost) {
                        // Destructive, and last: it closes the room for
                        // everybody, not just whoever tapped it.
                        ActionRow(Icons.Filled.Cancel, "End game", tint = Color(0xFFFF6B6B)) {
                            model.endGame(); showingActions = false
                        }
                    }
                }
            }
        }

    }

    if (picking) {
        val freezing = model.freezingRoundId
        RoundPickerDialog(
            freezing = freezing,
            // No backing out mid-freeze: the round is already being built and
            // closing the dialog would just hide that it is.
            onDismiss = { if (freezing == null) picking = false },
            bornFrom = model.state?.bornFrom,
            onPick = { model.freezeRound(it.roundId) },
        )
        // Closed when the round is BUILT, not when it is tapped. The spinner
        // in the row is the only thing telling the host their pick landed, so
        // it has to outlive the tap.
        var started by remember { mutableStateOf(false) }
        LaunchedEffect(freezing) {
            if (freezing != null) started = true else if (started) picking = false
        }
    }

    if (showingMenu) MenuDialog(model) { showingMenu = false }

    if (showingHistory) {
        HistoryDialog(model = model, onDismiss = { showingHistory = false })
    }

    if (lookingUp) {
        PlayerLookupSheet(onDismiss = { lookingUp = false })
    }
}

// Who is in the room, for a game that has no faces in it.
//
// With video on, the bottom third answers this without being asked: you can
// see who is here. Turn video off and the room goes anonymous — the only
// evidence anybody else exists is a guess chip scrolling past with a name on
// it, and a player who has not said anything yet leaves no trace at all. The
// host could not tell whether their mates had got in.
//
// So the band under the board lists them instead. Everyone who ever joined,
// kept permanently: the rows behind this are never deleted, so somebody whose
// phone died mid-round is still part of this game and still shown — greyed
// rather than gone, which is the difference between "they left" and "they were
// never here". The same list on every device, in slot order, so the third card
// along is the same person on all four screens.
@Composable
private fun PlayersBand(model: RoomViewModel) {
    val players = model.state?.participants.orEmpty().sortedBy { it.slot }
    if (players.isEmpty()) return
    // Four to a row, like the video grid, so a room does not change shape when
    // the same people play it the other way. A short row stretches to fill the
    // width rather than leaving a gap where the missing cards would be.
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xFF0A0A0C))
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        players.chunked(4).forEach { row ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                row.forEach { player ->
                    PlayerCard(model, player, Modifier.weight(1f))
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PlayerCard(model: RoomViewModel, player: RoomParticipant, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    var confirmingRemove by remember { mutableStateOf(false) }
    // Mirrors the video grid: the host can clear anybody but themselves.
    val canRemove = model.isHost && player.id != model.me?.id

    val initials = player.displayName.split(" ")
        .take(2)
        .mapNotNull { it.firstOrNull()?.toString() }
        .joinToString("")
        .uppercase()

    Column(
        modifier = modifier
            // Still listed, visibly not here. A card that simply vanished
            // would make the room look like it had never had them in it.
            .alpha(if (player.present) 1f else 0.4f)
            .clip(RoundedShape14)
            .background(Color(0xFF191C23))
            // Green means they are actually here.
            //
            // The card itself cannot say it: a seat is kept for the whole
            // game, so a room of four people who have all put their phones
            // down looks exactly like a room of four people waiting on you.
            // The border is the one bit of the card nothing else is using.
            .border(
                if (player.active) 1.5.dp else 1.dp,
                if (player.active) Color(0xFF4ADE80) else Color.White.copy(alpha = 0.08f),
                RoundedShape14,
            )
            // The same long press the faces answer to, so the gesture does
            // not change with the kind of room you are in.
            .combinedClickable(
                enabled = canRemove,
                onClick = {},
                onLongClick = { confirmingRemove = true },
            )
            .padding(vertical = 10.dp, horizontal = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(CircleShape)
                .background(
                    if (player.isHost) Color(0xFF8B5CF6) else Color(0xFF3A3A3F),
                ),
            contentAlignment = Alignment.Center,
        ) {
            Text(initials, fontSize = 13.sp, color = Color.White)
        }
        // The name as they gave it, everybody's the same way — your own card
        // says your name rather than "You". This is the list of who is in the
        // room, and a room where one card is labelled from the reader's point
        // of view is not the same list on four screens. Truncated rather than
        // wrapped: a second line would make one card taller than its
        // neighbours and the whole row with it.
        Text(
            player.displayName,
            fontSize = 12.sp,
            color = Color(0xFFE0E0E0),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        val total = model.state?.lives
        if (player.livesLeft != null && total != null) LivesRow(player.livesLeft, total, 9.dp)
    }

    if (confirmingRemove) {
        AlertDialog(
            onDismissRequest = { confirmingRemove = false },
            title = { Text("Remove ${player.displayName} from the game?") },
            text = { Text("They lose their place and their invite stops working.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmingRemove = false
                    scope.launch { model.removeParticipant(player.id) }
                }) { Text("Remove", color = Color(0xFFFF6B6B)) }
            },
            dismissButton = { TextButton(onClick = { confirmingRemove = false }) { Text("Cancel") } },
        )
    }
}

private val RoundedShape14 = RoundedCornerShape(14.dp)

@Composable
private fun VideoGrid(model: RoomViewModel) {
    if (model.tiles.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(model.videoNote ?: "connecting…", color = Color.DarkGray, fontSize = 12.sp)
        }
        return
    }
    // Rooms have no seat limit, so the grid wraps: at most four to a row, then
    // as many rows as it takes, every tile the same size. Derived from the
    // count rather than flowed by available width, because the compositor will
    // lay the recording out from the same rule and the two must not be able to
    // disagree. Up to four it is still a single row, so the games everybody
    // has played so far look exactly as they did.
    val rows = ceil(model.tiles.size / 4.0).toInt().coerceAtLeast(1)
    val columns = ceil(model.tiles.size / rows.toDouble()).toInt().coerceAtLeast(1)
    // No spacing: the faces meet each other and the edges of the screen, so
    // the bottom third reads as one band of video rather than a tray of cards.
    Column(Modifier.fillMaxSize()) {
        model.tiles.chunked(columns).forEach { row ->
            Row(Modifier.fillMaxWidth().weight(1f)) {
                row.forEach { tile ->
                    Box(Modifier.weight(1f).fillMaxHeight()) { Tile(model, tile) }
                }
                // A short last row keeps its tiles the size of all the others
                // rather than stretching them to fill the width.
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

// One face, and everything you can do about it.
//
// A long press rather than a visible button on every tile: faces in the bottom
// third have no room for chrome, and the more of them there are the less room
// there is. A long press is what Android already uses for "what can I do with
// this thing".
// combinedClickable is still marked experimental; it is the only way to get a
// long press on a Box without hand-rolling gesture detection.
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Tile(model: RoomViewModel, tile: RoomViewModel.Tile) {
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var reporting by remember { mutableStateOf(false) }
    var confirmingRemove by remember { mutableStateOf(false) }

    Box(
        Modifier
            .fillMaxSize()
            .background(Color(0xFF16161A))
            .combinedClickable(onClick = {}, onLongClick = { if (!tile.isLocal) menu = true }),
        contentAlignment = Alignment.Center,
    ) {
        val track = tile.track
        val lkRoom = model.room
        when {
            // Not a black rectangle with no explanation: blocking is something
            // you did, and the tile says so and how to undo it.
            tile.isBlocked -> Text("blocked — long press to undo", fontSize = 11.sp, color = Color.Gray)
            track != null && lkRoom != null ->
                // Positional: the published parameter names are not
                // what they look like from the Java signature.
                VideoTrackView(
                    track,
                    Modifier.fillMaxSize(),
                    lkRoom,
                    tile.isLocal,
                )
            else -> Text("camera off", fontSize = 11.sp, color = Color.Gray)
        }

        Text(
            if (tile.isLocal) "${tile.name} (you)" else tile.name,
            fontSize = 10.sp,
            color = Color.White,
            modifier = Modifier.align(Alignment.BottomStart).padding(4.dp),
        )

        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(
                text = { Text(if (tile.isBlocked) "Unblock ${tile.name}" else "Block ${tile.name}") },
                leadingIcon = {
                    Icon(
                        if (tile.isBlocked) Icons.Filled.Visibility else Icons.Filled.VisibilityOff,
                        contentDescription = null,
                    )
                },
                onClick = { menu = false; scope.launch { model.toggleBlock(tile) } },
            )
            DropdownMenuItem(
                text = { Text("Report ${tile.name}") },
                leadingIcon = { Icon(Icons.Filled.Flag, contentDescription = null) },
                onClick = { menu = false; reporting = true },
            )
            // Removing is the host's, and it is destructive, so it is last and
            // it asks first.
            if (model.isHost) {
                DropdownMenuItem(
                    text = { Text("Remove from game", color = Color(0xFFFF6B6B)) },
                    leadingIcon = {
                        Icon(Icons.Filled.PersonRemove, contentDescription = null, tint = Color(0xFFFF6B6B))
                    },
                    onClick = { menu = false; confirmingRemove = true },
                )
            }
        }
    }

    if (reporting) {
        val reasons = listOf(
            "abuse" to "Abusive behaviour",
            "harassment" to "Harassment",
            "nudity" to "Nudity or sexual content",
            "hate" to "Hate speech",
            "other" to "Something else",
        )
        AlertDialog(
            onDismissRequest = { reporting = false },
            title = { Text("Report ${tile.name}") },
            confirmButton = { TextButton(onClick = { reporting = false }) { Text("Cancel") } },
            text = {
                Column {
                    reasons.forEach { (code, label) ->
                        TextButton(onClick = {
                            reporting = false
                            scope.launch { model.report(tile, code) }
                        }) { Text(label) }
                    }
                }
            },
        )
    }

    if (confirmingRemove) {
        AlertDialog(
            onDismissRequest = { confirmingRemove = false },
            title = { Text("Remove ${tile.name} from the game?") },
            text = { Text("They lose their place and their invite stops working.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmingRemove = false
                    scope.launch { model.removePlayer(tile) }
                }) { Text("Remove", color = Color(0xFFFF6B6B)) }
            },
            dismissButton = { TextButton(onClick = { confirmingRemove = false }) { Text("Cancel") } },
        )
    }
}

// Every guess as it lands, in a band of its own under the faces.
//
// The board says what was RIGHT. It cannot say who said it, and it says
// nothing at all about the nineteen wrong answers that got you there — which
// is most of what actually happens in a round, and most of what is worth
// hearing back on the recording. So the names live here instead: a shallow
// strip of the last few guesses, newest nearest the edge you read from.
//
// 50dp, fixed. One row of pills rather than a scrolling list on purpose: a
// band this short can show one line well or two badly, and the thing being
// watched is the newest guess arriving, not the history.
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GuessFeed(model: RoomViewModel) {
    // More than the eye can follow anyway; the point of the tail is that a
    // guess you glanced away from has not gone.
    val window = 12
    val guesses = model.round?.board?.guesses ?: emptyList()
    // The log is append-only, so an index is a stable identity — which is what
    // lets a new guess animate in rather than the whole row redrawing.
    // Not named `items`: that is also the LazyRow builder's own name, and the
    // call below resolves to the wrong one.
    // withIndex is lazy and gives an Iterable, which has no takeLast — hence
    // the toList before it.
    val feed = guesses
        .withIndex()
        .toList()
        .takeLast(window)
        .reversed()

    val typing = model.typingNames.isNotEmpty()

    // A LazyRow keeps whatever offset it had, so anything inserted at the head
    // lands off the leading edge and is never seen — which is exactly where
    // both the typing chip and every new guess go. Snap back to the start
    // whenever the head changes, so the newest thing is always the thing you
    // are looking at.
    val listState = rememberLazyListState()
    LaunchedEffect(typing, feed.firstOrNull()?.index) {
        listState.animateScrollToItem(0)
    }

    // Which chip is showing its placing. The log index, so it stays with the
    // guess it was opened on as later ones arrive and push the row along.
    var tipFor by remember { mutableStateOf<Int?>(null) }
    // Long enough to read five characters and a number, and gone before it
    // can sit over somebody's face for the recording.
    LaunchedEffect(tipFor) {
        if (tipFor != null) {
            delay(4_000)
            tipFor = null
        }
    }
    // A new round is a new log, so the index it was anchored to means
    // something else now.
    LaunchedEffect(model.round?.instanceId) { tipFor = null }

    // Whose career is open, opened from a chip that scored. The footballer id
    // may be null — see the tap below — so the name travels with it.
    var showingPlayer by remember { mutableStateOf<Pair<Int?, String>?>(null) }

    LazyRow(
        state = listState,
        modifier = Modifier.fillMaxWidth().height(50.dp).background(Color(0xFF0A0A0C)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        contentPadding = PaddingValues(horizontal = 14.dp),
    ) {
        // A chip of its own at the head of the row, where the guess being
        // typed will land. Nothing in it but the dots: the pill it is about
        // to become carries the name, and saying it twice three seconds apart
        // is noise. The band no longer grows for it either, which is one less
        // thing moving while people are reading.
        if (typing) {
            item(key = "typing") {
                TypingChip(Modifier.animateItem())
            }
        }
        items(feed.size, key = { feed[it].index }) { i ->
            val guess = feed[i].value
            // Fired from the item's own first composition, so it is the
            // arrival that animates. A resync that re-sends the same log
            // re-uses the same keys and nothing replays.
            var shown by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) { shown = true }
            AnimatedVisibility(
                visible = shown,
                enter = fadeIn() + scaleIn(initialScale = 0.7f),
                exit = fadeOut(),
                modifier = Modifier.animateItem(),
            ) {
                GuessPill(
                    model = model,
                    guess = guess,
                    tipShown = tipFor == feed[i].index,
                    // A near miss shows its placing: that is the one verdict
                    // the board gives no feedback at all for. A hit opens the
                    // career of the player it put on the board — the same
                    // card the row itself opens, reached from the other end.
                    // The chip is where you are already looking when the name
                    // lands, and it outlives the row scrolling away.
                    //
                    // A duplicate opens it too: "already up there" is the one
                    // other verdict that names somebody the board knows, and
                    // being beaten to a name is exactly when you want to look
                    // the man up. A miss names nobody, so it does nothing.
                    tappable = guess.verdict == "near" || height(guess) != null ||
                        guess.verdict == "hit" ||
                        guess.verdict == "duplicate",
                    onTap = {
                        if (guess.verdict == "hit" || guess.verdict == "duplicate") {
                            // Opened even when the board cannot say who was
                            // found — an older log with no rank on it, a row
                            // with no footballer behind it. The card says it
                            // knows nothing, which is worse than the career
                            // and far better than a tap that does nothing.
                            // BoardSection takes the same line for the row.
                            val found = guess.matchedRank?.let { rank ->
                                model.round?.board?.revealed?.firstOrNull { it.rank == rank }
                            }
                            showingPlayer = found?.footballerId to (found?.name ?: guess.raw)
                        } else {
                            tipFor = if (tipFor == feed[i].index) null else feed[i].index
                        }
                    },
                )
            }
        }
    }

    showingPlayer?.let { (id, name) ->
        PlayerCardDialog(footballerId = id, name = name, onDismiss = { showingPlayer = null })
    }
}

/**
 * One height for everything in the guess row. The typing chip and a guess
 * have different contents — three dots against two runs of text — and padding
 * alone gave them visibly different heights sitting side by side. Stating it
 * once is the only way they stay equal.
 */
private val CHIP_HEIGHT = 32.dp

/**
 * The same pill a guess gets, in the one colour no verdict uses. It has to
 * read as a member of the row — it is standing where the next guess will go —
 * without reading as a verdict of its own.
 */
@Composable
private fun TypingChip(modifier: Modifier = Modifier) {
    Box(
        modifier
            .height(CHIP_HEIGHT)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.10f))
            .border(1.dp, Color.White.copy(alpha = 0.22f), CircleShape)
            .padding(horizontal = 13.dp),
        contentAlignment = Alignment.Center,
    ) {
        TypingDots(size = 4.dp, lift = 2.5f)
    }
}

// Name first, then what they said. That order because the name is what the
// board cannot tell you, and because a column of names down the leading edge
// is scannable in a way a column of guesses is not.
@Composable
private fun GuessPill(
    model: RoomViewModel,
    guess: ReplayGuess,
    tipShown: Boolean,
    /** Whether this verdict has anywhere to go. Decided by the caller, which
     *  is also the thing that knows what the tap should do. */
    tappable: Boolean,
    onTap: () -> Unit,
) {
    // A name still being looked up has no verdict yet, so it is drawn in the
    // one colour that is not one: grey, with the spinner saying why. Red
    // lands instantly and a few seconds later the same name can turn out to
    // be eleventh — both states honest, the sequence a bug.
    val waiting = guess.checking == true
    // Grey for the same reason, without the spinner: nobody is looking any
    // more, and our records still cannot say he is wrong.
    val unsure = !waiting && guess.verdict == "miss" && guess.unconfirmed == true
    val colour = if (waiting || unsure) WAITING_COLOUR
        else verdictColour(if (height(guess) != null) "near" else guess.verdict)
    val name = model.displayNameOfParticipant(guess.byParticipantId)
    // Only a near miss has anything to say: it is the one verdict where the
    // board gives no feedback at all, and "how close was that?" is the
    // question the whole room asks out loud.
    val tip = if (guess.verdict == "near") placing(model, guess) else height(guess)

    Row(
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .height(CHIP_HEIGHT)
            .clip(CircleShape)
            // Tinted by the verdict rather than coloured by it: twelve filled
            // pills in four colours is a bag of sweets, and the board is
            // already where colour means something.
            .background(colour.copy(alpha = 0.16f))
            .border(1.dp, colour.copy(alpha = 0.35f), CircleShape)
            .then(
                // No ripple and no indication: what the tap opens IS the
                // feedback, and a ripple inside a 32dp pill reads as the chip
                // itself being a button to somewhere.
                if (tappable) Modifier.clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onTap,
                ) else Modifier
            )
            .padding(horizontal = 11.dp),
    ) {
        if (name != null) {
            Text(name, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = colour, maxLines = 1)
        }
        Text(
            guess.raw,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            color = Color.White.copy(alpha = if (waiting) 0.75f else 0.92f),
            maxLines = 1,
        )

        if (waiting) {
            // Small enough to sit inside the pill without changing its
            // height, which is fixed so the typing chip and a guess stay
            // level. See CHIP_HEIGHT.
            CircularProgressIndicator(
                modifier = Modifier.size(12.dp),
                color = colour,
                strokeWidth = 1.5.dp,
            )
        }

        if (unsure) {
            Text("?", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = colour, maxLines = 1)
        }

        if (tip != null && tipShown) {
            // A Popup rather than an overlay inside the row: the band is 50dp
            // and a LazyRow clips, so anything drawn in place would be cut off
            // at the top edge. A popup is positioned against the chip's bounds
            // in window space and escapes both.
            ChipTip(tip, Color(0xFFFBBF24))
        }
    }
}

/** How tall a wrong answer really is, on a round about height. */
private fun height(guess: ReplayGuess): String? =
    guess.actual.takeIf { guess.verdict == "miss" && guess.checking != true }

/** "12th (4 goals)", or just the placing when the round was played before the
 *  server logged the number. */
private fun placing(model: RoomViewModel, guess: ReplayGuess): String {
    val rank = guess.matchedRank ?: return ""
    // The board's own words first. On a shirt round the number is a season
    // year and the metric is goals, so composing the two gave "13th (1997
    // goals)" one row under a badge that read 97-99.
    guess.display?.takeIf { it.isNotEmpty() }?.let { return "${ordinal(rank)} ($it)" }
    val stat = guess.value?.let { placingStat(it, guess.unit, model.round?.board?.metric) } ?: return ordinal(rank)
    return "${ordinal(rank)} ($stat)"
}

private val TIP_GAP = 8.dp
private val TIP_MARGIN = 10.dp

/**
 * A label above the thing it names, with an arrow pointing down at it.
 *
 * Internal and colour-taking because the board draws one over its flag
 * badge. Two hand-rolled tooltips would drift apart, and the room would end
 * up teaching two gestures that mean the same thing.
 */
@Composable
internal fun ChipTip(text: String, colour: Color) {
    val gap = with(LocalDensity.current) { TIP_GAP.roundToPx() }
    val margin = with(LocalDensity.current) { TIP_MARGIN.roundToPx() }

    Popup(
        popupPositionProvider = remember(gap, margin) {
            object : PopupPositionProvider {
                override fun calculatePosition(
                    anchorBounds: IntRect,
                    windowSize: IntSize,
                    layoutDirection: LayoutDirection,
                    popupContentSize: IntSize,
                ): IntOffset {
                    val centred = anchorBounds.left + (anchorBounds.width - popupContentSize.width) / 2
                    // Kept clear of both edges, so a chip at the end of the
                    // row does not get a tooltip hanging half off the screen.
                    val limit = windowSize.width - popupContentSize.width - margin
                    val x = if (limit < margin) margin else centred.coerceIn(margin, limit)
                    return IntOffset(x, anchorBounds.top - popupContentSize.height - gap)
                }
            }
        },
        // Non-focusable: a tooltip that took focus would put the keyboard
        // away mid-round. It closes on a second tap or on its own.
        properties = PopupProperties(focusable = false),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
                maxLines = 1,
                modifier = Modifier
                    .height(26.dp)
                    .clip(CircleShape)
                    .background(colour.copy(alpha = 0.92f))
                    .padding(horizontal = 12.dp)
                    .wrapContentHeight(),
            )
            // Pointing at the chip it belongs to. Without it the label floats
            // over the faces attached to nothing.
            Canvas(Modifier.size(width = 10.dp, height = 5.dp)) {
                drawPath(
                    Path().apply {
                        moveTo(0f, 0f)
                        lineTo(size.width, 0f)
                        lineTo(size.width / 2f, size.height)
                        close()
                    },
                    colour.copy(alpha = 0.92f),
                )
            }
        }
    }
}

/** The colour of no verdict. Deliberately not one of the four — a chip that is
 *  waiting must not look like an answer, and grey is the only thing in this
 *  row that already means "nothing has been decided here". */
private val WAITING_COLOUR = Color.White.copy(alpha = 0.45f)

private fun verdictColour(verdict: String): Color = when (verdict) {
    "hit" -> Color(0xFF4ADE80)
    "near" -> Color(0xFFFBBF24)
    "duplicate" -> Color(0xFF60A5FA)
    else -> Color(0xFFFF6B6B)
}

// Round types first, then the rounds of one type.
//
// Thousands of rounds in a single list is only any use to somebody who already
// knows the one they want, so that is what the search at the top is for: it
// looks across every type. Everybody else starts from what kind of round they
// fancy.
@Composable
internal fun RoundPickerDialog(
    freezing: Int?,
    onDismiss: () -> Unit,
    /** The introduction only talks about football, so it only offers it. */
    footballOnly: Boolean = false,
    bornFrom: Int? = null,
    onPick: (PoolRound) -> Unit,
) {
    var types by remember { mutableStateOf<List<RoundType>>(emptyList()) }
    var rounds by remember { mutableStateOf<List<PoolRound>>(emptyList()) }
    var type by remember { mutableStateOf<RoundType?>(null) }
    var query by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var attempt by remember { mutableStateOf(0) }

    LaunchedEffect(attempt) {
        loading = true
        val categories =
            if (footballOnly) listOf("football")
            else runCatching { Api.tenableCategories() }.getOrDefault(emptyList()).map { it.slug }
        val pool = categories.flatMap { runCatching { Api.roundPool(it, bornFrom) }.getOrDefault(emptyList()) }
        val held = pool.mapNotNull { it.type }.toSet()
        types = runCatching { Api.roundTypes(bornFrom) }.getOrDefault(emptyList()).filter { it.slug in held }
        rounds = pool
        loading = false
    }

    val matches = remember(query, rounds, type) {
        val q = query.trim().lowercase()
        rounds.asSequence()
            .filter { type == null || it.type == type?.slug }
            .filter { q.isEmpty() || it.title.lowercase().contains(q) }
            .take(200).toList()
    }
    val choosingType = type == null && query.isBlank() && types.isNotEmpty()
    fun upToTypes() { type = null; query = "" }

    AlertDialog(
        // Back goes up a level before it goes away.
        onDismissRequest = { if (type != null && freezing == null) upToTypes() else onDismiss() },
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (type != null) {
                    IconButton(onClick = ::upToTypes, enabled = freezing == null) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to round types")
                    }
                }
                Text(type?.label ?: "Choose a round type", fontSize = 20.sp)
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss, enabled = freezing == null) { Text("Cancel") }
        },
        text = {
            Column {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text(if (type == null) "Search every round" else "Filter these rounds") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (loading) {
                    CircularProgressIndicator(Modifier.padding(24.dp).align(Alignment.CenterHorizontally))
                } else if (rounds.isEmpty()) {
                    TextButton(onClick = { attempt++ }) { Text("Couldn\u2019t load the rounds. Try again") }
                } else if (choosingType) {
                    LazyColumn(Modifier.fillMaxHeight(0.7f)) {
                        types.groupBy { it.kind }.forEach { (kind, members) ->
                            item(key = kind) {
                                Text(
                                    kind,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Color(0xFF8A8A93),
                                    modifier = Modifier.padding(top = 14.dp, bottom = 2.dp),
                                )
                            }
                            items(members, key = { it.slug }) { each ->
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clickable { type = each }
                                        .padding(vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(each.label, fontSize = 15.sp, color = Color.White)
                                        Text(each.example, fontSize = 12.sp, color = Color(0xFF8A8A93))
                                    }
                                    Text(
                                        "${each.rounds}",
                                        fontSize = 12.sp,
                                        color = Color(0xFF8A8A93),
                                        modifier = Modifier.padding(start = 8.dp),
                                    )
                                }
                            }
                        }
                    }
                } else if (matches.isEmpty()) {
                    Text(
                        "Nothing matches \u201C${query.trim()}\u201D.",
                        fontSize = 13.sp,
                        modifier = Modifier.padding(vertical = 16.dp),
                    )
                } else {
                    LazyColumn(Modifier.fillMaxHeight(0.7f)) {
                        items(matches) { round ->
                            TextButton(
                                onClick = { onPick(round) },
                                enabled = freezing == null,
                            ) {
                              Row(
                                // Everything else fades back: one round is
                                // being built and the others are not choices
                                // any more until it is.
                                Modifier
                                    .fillMaxWidth()
                                    .alpha(if (freezing == null || freezing == round.roundId) 1f else 0.4f),
                                verticalAlignment = Alignment.CenterVertically,
                              ) {
                                Column(Modifier.weight(1f)) {
                                    // No schedule date. It is the solo web
                                    // game's calendar talking — a room plays
                                    // whichever round the host picks, so
                                    // "2027-07-18" was answering a question
                                    // nobody in a room is asking. The only
                                    // date worth a line here is the one below.
                                    Text(
                                        round.title,
                                        fontSize = 13.sp,
                                        // Dimmed rather than hidden or
                                        // disabled: a round you have played is
                                        // still a round you might want again,
                                        // with different people or on a night
                                        // the first one went badly.
                                        color = if (round.played) Color(0xFF8A8A93) else Color.Unspecified,
                                    )
                                    if (round.played) {
                                        Text(
                                            playedLabel(round),
                                            fontSize = 11.sp,
                                            color = Color(0xFF8A8A93),
                                        )
                                    }
                                }
                                // The spinner takes the badge's place rather
                                // than sitting beside it, so the row that is
                                // working is the row that was tapped and the
                                // list does not reflow under a thumb.
                                if (freezing == round.roundId) {
                                    CircularProgressIndicator(
                                        Modifier.padding(start = 8.dp).size(16.dp),
                                        strokeWidth = 2.dp,
                                    )
                                } else {
                                    round.grade?.let { GradeBadge(it) }
                                }
                              }
                            }
                        }
                    }
                }
            }
        },
    )
}

/**
 * The three dots that travel while somebody is typing.
 *
 * A drawn ellipsis rather than a "…" in the string, because the point of the
 * indicator is that something is happening right now — and a full stop that
 * never moves says the opposite. The wave is what every messaging app uses
 * for this, so it needs no explaining.
 *
 * One infinite clock shared by all three dots rather than three staggered
 * animations: the bubble is created and destroyed as people start and stop,
 * and per-dot animations restart from zero each time it reappears, which
 * makes the wave stutter on arrival.
 */
@Composable
private fun TypingDots(size: Dp = 3.5.dp, lift: Float = 2.5f) {
    val count = 3
    val transition = rememberInfiniteTransition(label = "typing")
    val t by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1100, easing = LinearEasing)),
        label = "phase",
    )
    Row(
        horizontalArrangement = Arrangement.spacedBy(maxOf(2.dp, size * 0.85f)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        repeat(count) { i ->
            // Each dot a third of a cycle behind the one before it.
            val phase = ((t - i.toFloat() / count) % 1f + 1f) % 1f
            val wave = max(0f, sin(phase * PI.toFloat()))
            Box(
                Modifier
                    .offset(y = (-lift * wave).dp)
                    .size(size)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.35f + 0.55f * wave)),
            )
        }
    }
}

/**
 * How hard the round is, as a word rather than a number.
 *
 * The pool size is what decides it and is deliberately NOT printed. "11
 * answers" invites the host to work out their own rule from it, and the rule
 * is counter-intuitive enough — small pool, hard round — that half of them
 * would read the number the other way round and distrust the label.
 *
 * Green, amber, red: the one place in this app a traffic light is the right
 * answer, because it is a three-point scale nobody needs explained.
 */
@Composable
internal fun GradeBadge(grade: RoundGrade) {
    val tint = when (grade) {
        RoundGrade.EASY -> Color(0xFF4ADE80)
        RoundGrade.MEDIUM -> Color(0xFFFABF4A)
        RoundGrade.HARD -> Color(0xFFF77070)
    }
    Text(
        grade.label,
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        color = tint,
        modifier = Modifier
            .padding(start = 8.dp)
            .clip(RoundedCornerShape(50))
            .background(tint.copy(alpha = 0.15f))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

/**
 * "Played 1 Nov", or how many times if it has come round more than once.
 *
 * Reads as a sentence rather than a count on its own, because the host is
 * scanning a list of a couple of thousand rounds and a bare "3" next to a
 * title could mean anything.
 */
private fun playedLabel(round: PoolRound): String {
    val times = if (round.playedCount > 1) "Played ${round.playedCount} times" else "Played"
    // SQLite hands back UTC with a space in the middle, so it is parsed rather
    // than trusted to any built-in format.
    val when_ = round.lastPlayedAt?.let {
        runCatching {
            java.time.LocalDateTime
                .parse(it.replace(' ', 'T'))
                .atZone(java.time.ZoneOffset.UTC)
                .withZoneSameInstant(java.time.ZoneId.systemDefault())
                .format(java.time.format.DateTimeFormatter.ofPattern("d MMM"))
        }.getOrNull()
    } ?: return times
    return if (round.playedCount > 1) "$times, last $when_" else "Played $when_"
}

@Suppress("unused")   // off while the Video/Chat tabs are hidden
@Composable
private fun ChatPanel(model: RoomViewModel, messages: List<ChatMessage>) {
    var draft by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    // Follow the conversation, the way every chat does. Keyed on the last id
    // rather than the count, so a resync that replaces the window still
    // scrolls correctly.
    LaunchedEffect(messages.lastOrNull()?.id) {
        if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex)
    }

    Column(Modifier.fillMaxSize()) {
        if (messages.isEmpty()) {
            Box(Modifier.weight(1f).fillMaxWidth().padding(12.dp)) {
                Text(
                    "No messages yet. Type here if your mic or camera isn't working.",
                    fontSize = 12.sp,
                    color = Color.Gray,
                )
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(messages, key = { it.id }) { message ->
                    val mine = message.participantId == model.seat?.participantId
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
                    ) {
                        Text(
                            message.displayName,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color.Gray,
                        )
                        Box(
                            Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .background(if (mine) Color(0xFF3B2E7A) else Color(0xFF2B2B2F))
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                        ) {
                            Text(message.body, fontSize = 14.sp, color = Color.White)
                        }
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = { Text("Message") },
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            Button(
                onClick = { model.sendChat(draft); draft = "" },
                enabled = draft.isNotBlank(),
            ) { Text("Send") }
        }
    }
}

// Hand the link to whatever the person uses to talk to their mates. A chooser
// rather than a specific app, because that is not ours to decide.
//
// One shape across all three clients — /join/<CODE> — because it is also what
// the website routes and what the two association files claim. A link that
// opens the app on one platform and the website on the other would be the same
// bug twice.
internal fun shareInvite(context: Context, code: String?) {
    if (code.isNullOrEmpty()) return
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, "Join my Tenable game: https://guessthelist.xyz/join/$code")
    }
    context.startActivity(Intent.createChooser(intent, "Share the invite"))
}


// A menu row with the icon in a fixed leading lane, so every label starts at
// the same x however wide its icon happens to draw.
@Composable
private fun ActionRow(
    icon: ImageVector,
    label: String,
    tint: Color = Color.White,
    onClick: () -> Unit,
) {
    DropdownMenuItem(
        leadingIcon = { Icon(icon, contentDescription = null, tint = tint) },
        text = { Text(label, color = tint, fontSize = 16.sp) },
        onClick = onClick,
    )
}


// Its own composable so AnimatedVisibility resolves to the plain overload:
// called inside a Box that sits in a Column, Kotlin picks ColumnScope's and
// refuses the implicit receiver.
//
// A near miss shouts; everything else murmurs. Being close is news, and amber
// against a green-and-violet board with dark text on a filled capsule is
// readable across a room on a video call. Being wrong is just an answer, and a
// quiet slate pill says it without stopping the game.
@Composable
private fun GuessToastView(toast: RoomViewModel.GuessToast?, modifier: Modifier = Modifier) {
    // Remembered so the words do not vanish a frame before the pill does,
    // which turns a fade-out into a flicker of empty capsule.
    var last by remember { mutableStateOf<RoomViewModel.GuessToast?>(null) }
    toast?.let { last = it }
    val shown = last

    AnimatedVisibility(
        visible = toast != null,
        enter = fadeIn() + scaleIn(initialScale = 0.88f),
        exit = fadeOut(),
        modifier = modifier,
    ) {
        val loud = shown?.emphatic == true
        Text(
            shown?.text.orEmpty(),
            fontSize = if (loud) 16.sp else 14.sp,
            fontWeight = if (loud) FontWeight.Bold else FontWeight.SemiBold,
            color = if (loud) Color(0xFF1C1705) else Color.White.copy(alpha = 0.92f),
            textAlign = TextAlign.Center,
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .clip(CircleShape)
                .background(if (loud) Color(0xFFFABF24) else Color(0xFF333945))
                .padding(
                    horizontal = if (loud) 20.dp else 16.dp,
                    vertical = if (loud) 14.dp else 11.dp,
                ),
        )
    }
}

/**
 * One name, several answers.
 *
 * "Hughes" on Northern Irish Premier League appearances is Aaron at 1st and
 * Michael at 9th, and the server has always given the guesser both. What the
 * game never did was say so, and from across the room the best guess of the
 * round looked exactly like two people answering at once.
 *
 * Cyan, which is the one colour a board of green and violet does not already
 * use. The word that did it is the headline; the names underneath are the
 * proof rather than the claim.
 */
@Composable
private fun SweepBannerView(model: RoomViewModel, modifier: Modifier = Modifier) {
    val took = model.sweep ?: return
    val ink = Color(0xFF051C24)
    val headline = when (took.names.size) {
        2 -> "TWO IN ONE"
        3 -> "THREE IN ONE"
        else -> "${took.names.size} IN ONE"
    }
    val list = when (took.names.size) {
        0, 1 -> took.names.joinToString("")
        else -> took.names.dropLast(1).joinToString(", ") + " and " + took.names.last()
    }
    val who = model.displayNameOfParticipant(took.byParticipantId)
    val credit = if (who != null) "$who got $list" else list

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .clip(RoundedRectangle)
            .background(Color(0xFF59DBF2))
            .clickable { model.clearSweep() }
            .padding(horizontal = 22.dp, vertical = 16.dp),
    ) {
        Text(
            headline,
            fontSize = 11.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 1.6.sp,
            color = ink.copy(alpha = 0.65f),
        )
        Text(
            took.raw.uppercase(),
            fontSize = 22.sp,
            fontFamily = AppFonts.Display,
            color = ink,
            maxLines = 1,
        )
        Text(
            credit,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = ink.copy(alpha = 0.78f),
            textAlign = TextAlign.Center,
            maxLines = 3,
        )
    }
}

/**
 * The trophy: somebody named a player the database had never heard of.
 *
 * It is the rarest thing that happens in a round and the game used to draw it
 * exactly like any other correct answer — a row turns green and nothing says
 * that the name was not merely missing from the board, it was missing from
 * the game. Scoring does not change; the moment does.
 *
 * Gold against a green-and-violet board, which is the one colour the board
 * does not already use.
 */
@Composable
private fun DiscoveryBannerView(model: RoomViewModel, modifier: Modifier = Modifier) {
    val found = model.discovery ?: return
    val ink = Color(0xFF1F1705)

    // The placing is only said on a ranked board, where it is the prize: the
    // man was eleventh, and that is a fact about him. An unordered pool
    // numbers its answers to store them, so the same number there is a row id
    // wearing an ordinal.
    //
    // A discovery can also land BELOW the board: a name nobody had recorded
    // who turns out to be thirteenth on a board of ten. He still earns the
    // banner — he exists because somebody here said so — but "13th on this
    // board" is a claim about a board with ten rungs, so the near miss is
    // named as one.
    val board = model.round?.board
    val ranked = board?.ordered == true
    val missed = ranked && found.rank > (board?.target ?: Int.MAX_VALUE)
    val place = when {
        !ranked -> ""
        missed -> " \u2014 ${ordinal(found.rank)}, just short of the board"
        else -> " \u2014 ${ordinal(found.rank)} on this board"
    }
    val who = model.displayNameOfParticipant(found.byParticipantId)
    val credit = if (who != null) {
        "$who named someone nobody had ever recorded$place"
    } else {
        "Nobody had ever recorded them$place"
    }

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .clip(RoundedRectangle)
            .background(Color(0xFFFAC738))
            .clickable { model.clearDiscovery() }
            .padding(horizontal = 22.dp, vertical = 16.dp),
    ) {
        Text(
            "NEW PLAYER DISCOVERED",
            fontSize = 11.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 1.6.sp,
            color = ink.copy(alpha = 0.65f),
        )
        Text(
            found.name.uppercase(),
            fontSize = 22.sp,
            fontFamily = AppFonts.Display,
            color = ink,
            textAlign = TextAlign.Center,
            maxLines = 2,
        )
        Text(
            credit,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = ink.copy(alpha = 0.75f),
            textAlign = TextAlign.Center,
            maxLines = 2,
        )
    }
}

private val RoundedRectangle = androidx.compose.foundation.shape.RoundedCornerShape(22.dp)
