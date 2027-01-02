package com.guessthelist.app

import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.livekit.android.LiveKit
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.track.VideoTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.DataPublishReliability
import io.livekit.android.room.participant.LocalParticipant
import io.livekit.android.room.participant.RemoteParticipant
import io.livekit.android.room.track.RemoteTrackPublication
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

/**
 * Owns the room: the seat, the authoritative state, and the LiveKit
 * connection that carries both the video and the server's state broadcasts.
 *
 * The contract is the same as iOS and the web harness, deliberately: a
 * broadcast says only that the version moved, and the board on screen always
 * came from GET /state. That keeps one code path from the event log to a
 * board — the same fold the recorded video will be rendered from. A client
 * applying broadcasts directly would be a second implementation of that fold,
 * free to drift, and nobody would notice until a recording showed something
 * the players never saw.
 */
class RoomViewModel(app: Application) : AndroidViewModel(app) {

    var seat by mutableStateOf<Seat?>(null); private set
    /** Assigning this renames the tiles, because that is where their names come
     *  from. LiveKit fires nothing when a participant's name turns up, so
     *  without this a tile that connected nameless stays nameless until a
     *  track event happens to redraw it — and a player with their camera off
     *  never produces one. */
    private var backingState by mutableStateOf<RoomState?>(null)
    var state: RoomState?
        get() = backingState
        private set(value) {
            backingState = value
            if (room != null) refreshTiles()
        }
    var inRoom by mutableStateOf(false); private set
    var tiles by mutableStateOf<List<Tile>>(emptyList()); private set

    /** The host's bearer token for this hour. Set by signing in, and by the
     *  refresh at launch that makes a sign-in outlive the process. See
     *  [restoreSession]. */
    var accessToken by mutableStateOf<String?>(null); private set
    var error by mutableStateOf<String?>(null)
    var videoNote by mutableStateOf<String?>(null)
    var lastGuess by mutableStateOf<GuessResult?>(null)
    var cameraOn by mutableStateOf(false); private set
    var micOn by mutableStateOf(false); private set

    /** Set the instant a control is tapped, so the button can acknowledge the
     *  tap before the work behind it is done. Turning a camera on is a
     *  possible reconnect and a publish — comfortably over a second — and for
     *  all of it the icon sat exactly as it was. That reads as a button that
     *  missed the tap, so you tap it again, and the second tap queues another
     *  round of the same work behind the first. */
    var cameraBusy by mutableStateOf(false); private set
    var micBusy by mutableStateOf(false); private set

    /** The version already on screen. Higher means we are behind; lower is an
     *  out-of-order message to ignore. */
    private var version = 0

    /** Exposed so the grid can render tracks; nothing outside mutates it. */
    var room by mutableStateOf<Room?>(null); private set
    private var poller: Job? = null

    private val prefs = app.getSharedPreferences("gtl", Context.MODE_PRIVATE)

    val me: RoomParticipant?
        get() = seat?.let { s -> state?.participants?.firstOrNull { it.id == s.participantId } }

    val isHost: Boolean get() = me?.isHost == true
    val round: RoomRound? get() = state?.round

    /** Whether this game is a video call. Decided by the host when the room
     *  was created and never changed. False means nobody dials LiveKit at
     *  all — no token, no connection, no camera — so the state broadcasts it
     *  would have carried are polled for instead. Absent means yes, which is
     *  what every room used to be. */
    val videoEnabled: Boolean get() = state?.video ?: true

    /**
     * Whether to ask the server to hold the poll open until something
     * happens. Always, now.
     *
     * This used to be "only when the LiveKit data channel is down", on the
     * reasoning that a live channel already pushes every change and polling is
     * then just a backstop. The reasoning is sound and the conclusion was
     * still wrong, because it makes the channel a single point of failure: one
     * dropped broadcast and the room goes quiet for the whole ten-second
     * backstop, which in a party game reads as the app being broken.
     *
     * A held request is not a second transport competing with the channel, it
     * is the same answer arriving by another road. It costs less than the poll
     * it replaces -- nothing at all while nothing happens, instead of a 7.9KB
     * snapshot every ten seconds saying so -- and it returns the instant the
     * room's version moves. Whichever road gets there first wins; the loser's
     * copy lands on state it already agrees with.
     */
    val holdsRequests: Boolean get() = true

    /** Who a participant id belongs to, for the things that name a player
     *  rather than draw their tile — the guess feed, and the recording after
     *  it. "You" for your own, because a feed of your own name reads oddly
     *  when half the rows are yours. */
    fun displayNameOfParticipant(id: Int?): String? {
        if (id == null) return null
        if (id == seat?.participantId) return "You"
        return state?.participants?.firstOrNull { it.id == id }?.displayName?.takeIf { it.isNotEmpty() }
    }

    /** Whether the introduction is on screen.
     *
     *  Shown once, to a phone that has never played: one that already knows
     *  its owner's name, or is holding a seat, does not need the game
     *  explained to it. The lobby can bring it back. */
    var showingOnboarding by mutableStateOf(onboardingDue(app)); private set

    /** In a room, but still on the introduction's invite step. The call and
     *  the push registration wait until the room is actually on screen. */
    private var arrivalPending = false

    fun openOnboarding() { showingOnboarding = true }

    /** [seen] is false for somebody who tapped a mate's link: they are here to
     *  join that game, and the introduction is still there the next time they
     *  open the app on their own. */
    fun closeOnboarding(seen: Boolean = true) {
        if (seen) prefs.edit().putBoolean(ONBOARDED_KEY, true).apply()
        showingOnboarding = false
        arrive()
    }

    /** Create the introduction's first game: a room, with its round lined up.
     *
     *  Marked as seen here rather than at the end. Sharing the invite means
     *  leaving for another app, and a host Android kills while they are in
     *  WhatsApp must come back to their room, not to the first slide.
     *
     *  Returns whether the round is waiting. Answered rather than left in
     *  [error], which the next poll to get through clears. */
    suspend fun hostFirstGame(joined: JoinedRoom, roundId: Int): Boolean {
        enter(joined, settingUp = true)
        prefs.edit().putBoolean(ONBOARDED_KEY, true).apply()
        runCatching { seat?.let { Api.freezeRound(it, roundId) } }
        refresh()
        return pendingInstanceId != null
    }

    /** The half of entering a room that puts something in front of the player. */
    private fun arrive() {
        if (!arrivalPending) return
        arrivalPending = false
        if (!inRoom) return
        viewModelScope.launch { connectMedia() }
        // Asked for here, in a room, because this is the first moment
        // "we'll tell you when the next game starts" explains itself — and
        // because registering a guest's phone needs the participant token of a
        // game they are in, which they now have.
        Push.start(getApplication())
    }

    // Turns and lives

    val takingTurns: Boolean get() = state?.mode == MODE_TURNS

    /** Whether a guess from this phone would be accepted right now. */
    val canGuess: Boolean
        get() {
            val current = round?.takeIf { it.isLive } ?: return false
            return !takingTurns || current.turnParticipantId == null ||
                current.turnParticipantId == seat?.participantId
        }

    /** This player's lives, or the room's when they are shared. */
    val livesLeft: Int? get() = if (takingTurns) me?.livesLeft else round?.livesLeft

    /** "Your turn" or "Sam's turn", while there is one. */
    val turnLabel: String?
        get() {
            val id = round?.takeIf { takingTurns && it.isLive }?.turnParticipantId ?: return null
            if (id == seat?.participantId) return "Your turn"
            return displayNameOfParticipant(id)?.let { "$it\u2019s turn" }
        }

    fun skipTurn() {
        val instanceId = round?.instanceId ?: return
        act { Api.skipTurn(it, instanceId) }
    }

    /** The one-time launch restore, held so the invite handler can wait on
     *  the same work instead of racing it. */
    private val launchRestore: Job = viewModelScope.launch {
        // Sign-in first. The seat restore does not need it, but the join that
        // may follow does, and ordering them is free.
        restoreSession()
        restoreSeat()
    }

    /**
     * Wait for who-this-is and are-they-already-in-a-game to be settled.
     *
     * The fix for the host who taps a notification and arrives as a stranger.
     * A tap that LAUNCHES the app delivers the invite within a frame or two,
     * while the sign-in refresh and the seat restore are still round-tripping
     * — so the lobby auto-joined with no bearer token, and the server, which
     * looks a signed-in person up by user_id and a guest up by device, matched
     * neither. The host took a second seat in their own room, as a player.
     */
    suspend fun awaitLaunch() = launchRestore.join()

    /**
     * Turn a stored refresh token back into a signed-in host.
     *
     * Failure is silent on purpose. A host who is not signed in is the lobby
     * as it has always been — an email and a password — and a red line across
     * it at launch would be the app reporting a password nobody has typed.
     */
    private suspend fun restoreSession() {
        val stored = prefs.getString(AUTH_KEY, null) ?: return
        try {
            signedIn(Api.refreshSession(stored))
        } catch (failure: Api.Failure) {
            // Our own server, not the edge in front of it, saying the token is
            // spent or expired. Keeping it would present it again next launch,
            // and a second presentation of a spent token is what the server
            // reads as a leak.
            if (failure.fromServer && failure.status == 401) {
                prefs.edit().remove(AUTH_KEY).apply()
            }
        } catch (_: Exception) {
            // Probably the network. Keep the token and try again next launch,
            // rather than signing the host out because a train went into a
            // tunnel.
        }
    }

    /** One place where a token pair becomes a session, so the refresh half is
     *  never the thing somebody forgets to store. */
    fun signedIn(pair: TokenPair) {
        accessToken = pair.accessToken
        prefs.edit().putString(AUTH_KEY, pair.refreshToken).apply()
    }

    // MARK: Entering and leaving

    fun enter(joined: JoinedRoom, settingUp: Boolean = false) {
        if (inRoom && seat?.code != joined.code) putDownRoom()
        val newSeat = Seat(joined.code, joined.participantId, joined.participantToken)
        seat = newSeat
        state = joined.state
        version = joined.stateVersion
        inRoom = true
        saveSeat(newSeat)
        startPolling()
        arrivalPending = true
        if (!settingUp) arrive()
    }

    // Leave the screen FIRST, then tell the network. The leave call and
    // LiveKit's disconnect both wait on something that can hang, and while
    // they hung the button looked broken: you tapped Leave and sat in the
    // room. Going back to the lobby is not a request that can fail, so it
    // does not wait on one.
    fun leave(announce: Boolean = true) {
        val leaving = seat
        val call = clearRoom()
        leaving?.let { SeatStore.remove(getApplication(), it.code) }
        viewModelScope.launch {
            if (announce && leaving != null) runCatching { Api.leave(leaving) }
            runCatching { call?.disconnect() }
        }
    }

    /** Look away from this game without leaving it. The seat is kept, so the
     *  turn still comes round and the game is still on the list. */
    fun putDownRoom() {
        val call = clearRoom()
        SeatStore.putDown(getApplication())
        viewModelScope.launch { runCatching { call?.disconnect() } }
    }

    /** Take the room off the screen, and hand back the call to hang up. */
    private fun clearRoom(): Room? {
        val call = room
        poller?.cancel(); poller = null
        room = null
        tiles = emptyList()
        seat = null; state = null; version = 0; inRoom = false
        arrivalPending = false
        holdDropped = false
        micOn = false; cameraOn = false
        videoNote = null
        rejectedGuess = null
        guessToast = null
        typingUntil = emptyMap()
        typingFromPoll = emptyList()
        CallService.stop(getApplication())
        return call
    }

    // Every game this person is in

    var rooms by mutableStateOf<List<RoomSummary>>(emptyList()); private set

    /** Ask the server, which knows about games this phone has forgotten — a
     *  host's other handset, a reinstall — and hands back a live token for
     *  each. Failure leaves the last list up: it is a menu, not an alarm. */
    suspend fun loadRooms() {
        val app: Application = getApplication()
        val found = runCatching {
            Api.myRooms(SeatStore.all(app).map { it.token }, Push.secret(app), accessToken)
        }.getOrNull() ?: return
        rooms = found
        // A seat the server no longer lists is one that has ended or been
        // taken away. Not the one on screen, whose own poll will say so.
        val codes = found.map { it.code }.toSet()
        SeatStore.all(app)
            .filter { it.code !in codes && it.code != seat?.code }
            .forEach { SeatStore.remove(app, it.code) }
    }

    /** Put another game on screen. The one being looked at stays up until the
     *  new one has answered, so a tap on a bad connection costs nothing. */
    suspend fun open(next: Seat, quietly: Boolean = false): Boolean {
        if (next.code == seat?.code) return true
        val app: Application = getApplication()
        try {
            val fresh = Api.roomState(next)
            // A seat in a game that is already over is rubbish to throw away,
            // not a room to walk back into. Restoring it anyway put the room
            // on screen for one poll and then reported "the host ended the
            // game" — a true sentence about a game you left, landing on the
            // lobby just as you tapped an invite to a new one, where it reads
            // as a verdict on the link you just opened.
            if (fresh.status == "ended") {
                SeatStore.remove(app, next.code)
                if (!quietly) error = "That game has finished."
                return false
            }
            if (inRoom) putDownRoom()
            error = null
            // Same renewal as the poll: a seat reopened a few hours before it
            // would have expired gets another day, rather than a game that
            // starts fine and drops everyone twenty minutes in.
            val restored = next.copy(token = fresh.participantToken ?: next.token)
            SeatStore.save(app, restored)
            seat = restored; state = fresh; version = fresh.stateVersion; inRoom = true
            startPolling()
            // The same arrival enter() gets, because there are several ways
            // into a room and only one of them used to register the phone.
            arrivalPending = true
            arrive()
            return true
        } catch (failure: Api.Failure) {
            if (failure.isGone) SeatStore.remove(app, next.code)
            if (!quietly) {
                error = if (failure.isGone) "That room is no longer available." else Api.humanMessage(failure)
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // Probably the network; the stored seat is kept for next time.
            if (!quietly) error = Api.humanMessage(e)
        }
        return false
    }

    private suspend fun restoreSeat() {
        open(SeatStore.current(getApplication()) ?: return, quietly = true)
    }

    private fun saveSeat(value: Seat) = SeatStore.save(getApplication(), value)

    // MARK: State

    /**
     * Take a snapshot the server built and make it the board on screen.
     *
     * Its own method because a poll is no longer the only thing that brings
     * one: a guess now comes back WITH the board it changed, which is the
     * round trip the guesser was waiting through. Both paths have to apply
     * it identically — the version gate above all, or a snapshot arriving
     * out of order would walk the board backwards.
     */
    private fun apply(next: RoomState) {
        if (next.code != seat?.code || next.stateVersion < version) return
        version = next.stateVersion
        state = next
        noteSweep()
        noteDiscovery()
        // The host ended it. Everyone else finds out here, on the next poll
        // or the next broadcast, rather than staying in a room that no
        // longer exists.
        if (next.status == "ended") {
            error = "The host ended the game."
            leave(announce = false)
        }
    }

    /**
     * @param holding let the server keep the request open until the room
     *   changes. Only the poll loop does this, and only where it is the
     *   transport: every other caller wants the state as it stands now, and
     *   would otherwise block on somebody else taking their turn.
     */
    /**
     * Set when a held request came back as a network fault rather than an
     * answer, which is not the same thing as being offline.
     *
     * A hold is a request deliberately left open for up to 25 seconds with no
     * bytes on it. Anything between here and the server is entitled to take a
     * silent connection for a dead one and close it -- an edge proxy reaping
     * idle sockets, a deploy swapping the process out from under the waiters,
     * a phone changing network. The client cannot tell that apart from the
     * cable being out, and it used to call every one of them "can't reach the
     * game" under a board that was working perfectly.
     *
     * So a failed hold accuses nobody. It asks the next poll not to hold, and
     * that one answers the question honestly: a plain request either returns,
     * which proves the hold was the only casualty, or fails fast, which is a
     * real connection problem and says so.
     */
    private var holdDropped = false

    suspend fun refresh(holding: Boolean = false) {
        val current = seat ?: return
        // One straight question after a dropped hold, then back to holding.
        val held = holding && !holdDropped
        try {
            // Only where the poll is the transport. In a video game LiveKit
            // carries this, and saying it twice would have the server's
            // answer fighting the data channel's.
            val next = Api.roomState(
                current,
                if (videoEnabled) null else polledTyping,
                if (held) version else null,
            )
            // Another game went on screen while this one was answering.
            if (seat?.code != current.code) return
            // Renew the seat before anything else can fail. The token has a
            // life of a day and the poll runs every ten seconds, so a game
            // that stays open overnight carries on rather than telling four
            // people the room has gone.
            next.participantToken?.let { renewed ->
                if (renewed != current.token) {
                    val fresh = current.copy(token = renewed)
                    seat = fresh
                    saveSeat(fresh)
                }
            }
            // A poll that gets through retires whatever the last one said.
            // Without this, "Reconnecting…" outlives the reconnection.
            if (error != null) error = null
            // Before the version gate: who is typing is not part of the
            // state the version describes, and a poll that arrives with
            // nothing new to say still carries fresh dots.
            if (!videoEnabled) typingFromPoll = next.typing
            apply(next)
            holdDropped = false
        } catch (failure: Api.Failure) {
            // Nobody is looking at that game any more, and its troubles are
            // not news about the one they are looking at.
            if (seat?.code != current.code) return
            if (failure.isGone) {
                error = "That room is no longer available."
                leave(announce = false)
            } else {
                // Everything else, the edge answering for the server mid-deploy
                // included, is phrased by humanMessage — the only thing allowed
                // to put words on that line.
                error = Api.humanMessage(failure)
            }
        } catch (e: IOException) {
            if (seat?.code != current.code) return
            // See holdDropped. Say nothing; ask the next poll plainly.
            if (held) holdDropped = true else error = Api.humanMessage(e)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            error = Api.humanMessage(e)
        }
    }

    /** The transport. Every change reaches the phone either by the LiveKit
     *  data channel or by a held request returning, whichever is first, so
     *  neither one going quiet takes the room with it. */
    private fun startPolling() {
        poller?.cancel()
        poller = viewModelScope.launch {
            while (true) {
                refresh(holding = holdsRequests)
                // A held request has already waited -- it came back because
                // something happened, or because the hold ran out -- so going
                // straight round again is not a busy loop, it is the next
                // hold. The short delay only stops a server that answers
                // instantly (an older build, an error) spinning this hot.
                delay(150)
            }
        }
    }

    // MARK: Media

    private suspend fun connectMedia(): Boolean {
        // Nothing to dial. The server refuses to mint a token for one of
        // these rooms, so asking would be a round trip to a 409 — and this
        // runs on every join and every resume.
        if (!videoEnabled) return false
        val current = seat ?: return false
        val credentials = try {
            Api.livekitCredentials(current)
        } catch (e: Exception) {
            android.util.Log.w("Room", "livekit credentials failed", e)
            videoNote = "Video isn't available right now."
            return false
        }

        if (seat?.code != current.code) return false
        val newRoom = LiveKit.create(appContext = getApplication())
        room = newRoom

        viewModelScope.launch {
            newRoom.events.collect { event ->
                when (event) {
                    is RoomEvent.DataReceived -> {
                        when (event.topic) {
                            STATE_TOPIC -> handleBroadcast(String(event.data))
                            TYPING_TOPIC ->
                                handleTyping(String(event.data), event.participant?.identity?.value)
                        }
                    }
                    is RoomEvent.ParticipantConnected,
                    is RoomEvent.ParticipantDisconnected,
                    is RoomEvent.TrackSubscribed,
                    is RoomEvent.TrackUnsubscribed,
                    is RoomEvent.TrackPublished,
                    is RoomEvent.TrackUnpublished,
                    // Muting does not unpublish, so without these a muted
                    // camera kept showing its last frame.
                    is RoomEvent.TrackMuted,
                    is RoomEvent.TrackUnmuted,
                    is RoomEvent.LocalTrackSubscribed,
                    is RoomEvent.TrackStreamStateChanged -> refreshTiles()
                    else -> Unit
                }
            }
        }

        try {
            // Connect first. The data channel carries the state broadcasts, so
            // the game has to keep working for someone who refuses the camera.
            newRoom.connect(credentials.url, credentials.token)
            // Put down while it was connecting, so there is nobody to be
            // heard by.
            if (room !== newRoom) {
                newRoom.disconnect()
                return false
            }
            // You arrive muted with your camera off, and turn them on when you
            // are ready. Joining a call already broadcasting is how people end
            // up on camera before they meant to be.
            cameraOn = false
            micOn = false
            videoNote = null
            refreshTiles()
            return true
        } catch (e: Exception) {
            // Drop the half-built room. Keeping it was what turned a failed
            // connection into an SDK complaint about a missing publisher when
            // the camera button was tapped minutes later; the real fault was
            // here, and it said so at the time.
            if (room !== newRoom) return false
            room = null
            runCatching { newRoom.disconnect() }
            android.util.Log.w("Room", "livekit connect failed", e)
            videoNote = "Couldn't connect the video call."
            refreshTiles()
            return false
        }
    }

    /** A room object is not a connection: publishing needs the transport that
     * connect builds, so the camera and mic ask for one rather than finding
     * out from the SDK. */
    private suspend fun ensureMediaConnected(): Boolean {
        val current = room
        if (current != null && current.state == Room.State.CONNECTED) return true
        if (current != null &&
            (current.state == Room.State.CONNECTING || current.state == Room.State.RECONNECTING)
        ) {
            videoNote = "Still connecting to the call — try again in a moment."
            return false
        }
        if (current != null) {
            room = null
            runCatching { current.disconnect() }
        }
        return connectMedia()
    }

    // A throw is not "nothing happened": runCatching used to swallow the
    // reason, so a refused permission and a broken camera looked identical,
    // which is to say they looked like nothing at all.
    /**
     * Publish, and if the transport turns out not to be there, rebuild the
     * connection and publish once more.
     *
     * A connected room is not a promise that there is anything to publish
     * into. The SDK closes its transports and builds new ones around a full
     * reconnect — which is what backgrounding the app and coming back to it
     * causes — and a publish landing in that gap fails on a missing publisher.
     * Nothing announces the gap, so attempting the publish is the only way to
     * find it, and a fresh connection is the only way out of it.
     *
     * iOS can tell that case apart by its error type and retries only that
     * one; the Kotlin SDK reports it as a plain exception with no type to
     * match on, so this retries any publish failure once. The cost of being
     * wrong is a reconnect before a genuinely broken camera admits it.
     */
    private suspend fun publishing(work: suspend (LocalParticipant) -> Unit): Result<Unit> {
        val current = room ?: return Result.success(Unit)
        return runCatching { work(current.localParticipant) }.recoverCatching { failure ->
            room = null
            runCatching { current.disconnect() }
            if (!connectMedia()) throw failure
            work(room?.localParticipant ?: throw failure)
        }
    }

    suspend fun setCamera(on: Boolean) {
        // One tap at a time. Without this the taps that the old, unresponsive
        // button invited each started their own reconnect-and-publish.
        if (cameraBusy) return
        cameraBusy = true
        try {
            if (on && !hasPermission(Manifest.permission.CAMERA)) {
                videoNote = "Camera is blocked — allow it for Tenable in Settings."
                return
            }
            if (!ensureMediaConnected()) return
            publishing { it.setCameraEnabled(on) }
                .onSuccess { if (on) videoNote = null }
                .onFailure {
                    android.util.Log.w("Room", "camera publish failed", it)
                    videoNote = "Could not ${if (on) "start" else "stop"} your camera."
                }
            cameraOn = room?.localParticipant?.isCameraEnabled ?: false
            refreshTiles()
        } finally {
            cameraBusy = false
        }
    }

    suspend fun setMicrophone(on: Boolean) {
        if (micBusy) return
        micBusy = true
        try {
            if (on && !hasPermission(Manifest.permission.RECORD_AUDIO)) {
                videoNote = "Mic is blocked — allow it for Tenable in Settings."
                return
            }
            if (!ensureMediaConnected()) return
            publishing { it.setMicrophoneEnabled(on) }
                .onSuccess { if (on) videoNote = null }
                .onFailure {
                    android.util.Log.w("Room", "mic publish failed", it)
                    videoNote = "Could not ${if (on) "unmute" else "mute"}."
                }
            micOn = room?.localParticipant?.isMicrophoneEnabled ?: false
            // Follows what the microphone is actually doing, not what was
            // asked for: a publish that failed leaves the mic off, and a
            // service claiming otherwise would sit in the shade saying the
            // room can hear you when it cannot.
            if (micOn) CallService.start(getApplication()) else CallService.stop(getApplication())
            refreshTiles()
        } finally {
            micBusy = false
        }
    }

    /** Whether the camera was on when the app went off screen, so returning
     *  can put it back exactly as it was found. */
    private var cameraBeforeBackground = false

    /**
     * Going off screen keeps the call; it just stops the camera.
     *
     * A backgrounded process gets no camera frames, and nothing says so — the
     * track stays published and everyone else's view of you freezes on your
     * last frame and holds it. The room then watches a still photograph it
     * believes is live, which is worse than seeing a camera-off tile, because
     * a camera-off tile is true. Unpublishing says the true thing.
     *
     * The microphone is deliberately left alone: keeping talking while the
     * phone is in your pocket is the point, and CallService is what makes it
     * possible.
     */
    fun onEnterBackground() {
        cameraBeforeBackground = cameraOn
        if (cameraOn) viewModelScope.launch { setCamera(false) }
    }

    fun onEnterForeground() {
        if (!cameraBeforeBackground) return
        cameraBeforeBackground = false
        viewModelScope.launch { setCamera(true) }
    }

    private fun hasPermission(name: String): Boolean =
        ContextCompat.checkSelfPermission(getApplication(), name) == PackageManager.PERMISSION_GRANTED

    // Tiles carry the TRACK, not just the participant.
    //
    // This used to assign `listOf(localParticipant) + remoteParticipants` —
    // the same object references every time, so every rebuilt list was
    // structurally EQUAL to the last one. mutableStateOf compares with
    // structural equality by default, decided nothing had changed, and skipped
    // recomposition. The camera really was publishing (the button said so),
    // the grid simply never re-read it, so neither your own picture nor
    // anybody else's ever appeared. It was hidden until now because the camera
    // used to be switched on during connect, before the first composition.
    //
    // A Tile holding the track changes when the track does, which is exactly
    // what structural equality should be comparing.
    /** The display name the server has for a LiveKit identity, or null if this
     *  is not one of ours. Identities are "p<participant id>" — see the
     *  livekit-token route, which mints them that way for exactly this. */
    private fun knownName(identity: String?): String? {
        val id = identity?.removePrefix("p")?.toIntOrNull() ?: return null
        return state?.participants?.firstOrNull { it.id == id }?.displayName?.takeIf { it.isNotEmpty() }
    }

    private fun refreshTiles() {
        val current = room ?: run { tiles = emptyList(); return }
        val participants = listOf<Participant>(current.localParticipant) + current.remoteParticipants.values
        tiles = participants.map { p ->
            // The server is what knows who is in this room. LiveKit's own name
            // is a convenience that arrives with the connection and can come
            // back empty after one is resumed — which is what backgrounding the
            // app did on iOS: the other player's tile came back as "?" and
            // stayed that way, because nothing redraws a tile whose camera is
            // off. Identities are minted as "p<participant id>" precisely so a
            // tile can be matched to the room state, so look the name up there
            // first and keep LiveKit's as the fallback rather than the source.
            val identity = p.identity?.value
            val mine = if (p is LocalParticipant) me?.displayName else null
            Tile(
                identity = identity.orEmpty(),
                name = knownName(identity)
                    ?: p.name?.takeIf { it.isNotEmpty() } ?: mine ?: identity ?: "?",
                isLocal = p is LocalParticipant,
                // A muted camera still HAS its track — muting stops the
                // frames, it does not unpublish. Handing that track to the
                // renderer leaves whatever arrived last frozen on screen, so
                // turning your camera off looked like freezing rather than
                // leaving. Muted is treated as no track at all, which is what
                // draws "camera off".
                track = p.getTrackPublication(Track.Source.CAMERA)
                    ?.takeIf { !it.muted }
                    ?.track as? VideoTrack,
                participant = p,
                isBlocked = p.identity?.value in blocked,
            )
        }
    }

    data class Tile(
        val identity: String,
        val name: String,
        val isLocal: Boolean,
        val track: VideoTrack?,
        val participant: Participant,
        /** Blocked by THIS viewer. Nobody else's screen changes. */
        val isBlocked: Boolean = false,
    ) {
        /**
         * The server's participant row, which is what every room endpoint is
         * keyed on. LiveKit identities are minted as "p<id>" precisely so this
         * is possible — see the livekit-token route.
         */
        val participantId: Int? get() = identity.removePrefix("p").toIntOrNull()
    }

    /**
     * Players this viewer has blocked, by LiveKit identity.
     *
     * Blocking is local and immediate: it unsubscribes from their tracks, so
     * their video and audio stop arriving at this device entirely. Nothing is
     * sent to the server and nobody else's screen changes — which is the
     * point. You should not have to ask anyone's permission to stop looking at
     * someone, and it works even when the person you want to block is the
     * host.
     */
    var blocked by mutableStateOf<Set<String>>(emptySet())
        private set

    suspend fun toggleBlock(tile: Tile) {
        if (tile.isLocal) return
        val remote = tile.participant as? RemoteParticipant ?: return
        val blocking = tile.identity !in blocked
        blocked = if (blocking) blocked + tile.identity else blocked - tile.identity

        // Unsubscribing, not muting locally: the track stops being delivered
        // at all, so a blocked player costs no bandwidth and cannot reappear
        // because some composable read the publication directly.
        remote.trackPublications.values.forEach { publication ->
            (publication as? RemoteTrackPublication)?.setSubscribed(!blocking)
        }
        refreshTiles()
    }

    suspend fun report(tile: Tile, reason: String) {
        val current = seat ?: return
        val id = tile.participantId ?: return
        runCatching { Api.report(current, id, reason) }
            .onSuccess { videoNote = "Reported. Block them too if you don't want to see or hear them." }
            .onFailure { error = Api.humanMessage(it) }
    }

    suspend fun removePlayer(tile: Tile) {
        removeParticipant(tile.participantId ?: return)
    }

    /**
     * The same removal, named by seat rather than by face. A room with video
     * off has no tile to long-press, and the players band is the only place
     * the host can get at a seat that should not be there — an abandoned one
     * from a phone that reinstalled, say, which is a card nobody is sitting
     * in and nobody can clear.
     */
    suspend fun removeParticipant(id: Int) {
        val current = seat ?: return
        runCatching { Api.removePlayer(current, id) }
            .onSuccess { refresh() }
            .onFailure { error = Api.humanMessage(it) }
    }

    private fun handleBroadcast(text: String) {
        val message = Api.parseBroadcast(text) ?: return
        if (message.stateVersion <= version) return
        viewModelScope.launch { refresh() }
    }

    // MARK: Host actions

    // A new round is a new argument. Whatever the last one turned down is no
    // longer anybody's decision to make.
    /** Which round is being frozen right now, if any.
     *
     *  Picking one is not instant — the server derives the ten answers at
     *  that moment, and the slowest boards take a few seconds. Until this
     *  existed the dialog shut on the tap and the room sat unchanged, so the
     *  pick looked like it had been dropped. */
    var freezingRoundId by mutableStateOf<Int?>(null); private set

    fun freezeRound(roundId: Int) {
        if (freezingRoundId != null || seat == null) return
        rejectedGuess = null
        freezingRoundId = roundId
        // finally, not after the call: a round that fails to freeze must still
        // give the dialog back, or the host is stuck looking at a spinner.
        act { try { Api.freezeRound(it, roundId) } finally { freezingRoundId = null } }
    }

    /** The round WAITING to be started, which is not always the one on the
     *  board: after a round finishes the board keeps its answers up while the
     *  next one is lined up. */
    val pendingInstanceId: Int? get() = state?.pendingInstanceId

    fun startRound() {
        val instanceId = pendingInstanceId ?: return
        act { Api.startRound(it, instanceId) }
    }

    /// What to say about the last guess, when the board cannot say it.
    ///
    /// A hit needs nothing — a row turns green. Everything else does: a near
    /// miss where they placed, a duplicate that it is already up there, and a
    /// miss that the name was not recognised AT ALL. That last one was silent
    /// until now, which is indistinguishable from the app being broken: you
    /// type a name, feel a buzz, and nothing happens.
    ///
    /// [emphatic] near misses shout; the rest murmur. Being close is news,
    /// being wrong is just an answer.
    /**
     * The sweep currently being celebrated, or null.
     *
     * One surname, several players. The server has always scored it — nobody
     * shouting "Hughes" at a board holding Aaron and Michael means one
     * particular Hughes — and until now it happened in silence: two rows turn
     * green in the same instant and nothing joins them up.
     */
    var sweep by mutableStateOf<Sweep?>(null); private set

    /**
     * Which round we have seen a board for, and the sweep it already had when
     * we first saw it.
     *
     * Joining a room halfway through must not replay somebody else's moment
     * as if it had just happened. The first board of a round sets the mark,
     * and only a sweep after that is news.
     */
    private var sweepInstance: Int? = null
    private var celebratedSweep: Int? = null
    private var sweepShown = 0

    private fun noteSweep() {
        val current = round ?: return
        val took = current.board.sweep
        if (sweepInstance != current.instanceId) {
            sweepInstance = current.instanceId
            celebratedSweep = took?.tMs
            sweep = null
            return
        }
        if (took == null || took.tMs == celebratedSweep) return
        celebratedSweep = took.tMs
        sweep = took
        sweepShown += 1
        val shown = sweepShown
        viewModelScope.launch {
            // Long enough to read three names and look up at whoever said
            // them. It outlasts a guess toast on purpose.
            delay(5_000)
            if (sweepShown == shown) sweep = null
        }
    }

    /** Dismissed by tapping it, for anyone who has already read it. */
    fun clearSweep() { sweep = null }

    /**
     * The discovery currently being celebrated, or null.
     *
     * Somebody names a player the database has never heard of, the game looks
     * them up, finds they belong, and puts them on the board. It is the best
     * thing that happens in a round, and it was drawn exactly like any other
     * correct answer. This is the trophy.
     */
    var discovery by mutableStateOf<Discovery?>(null); private set

    /**
     * Which round we have seen a board for, and the discovery it already had
     * when we first saw it.
     *
     * Joining a room halfway through must not replay somebody else's trophy
     * as if it had just happened. The first board of a round sets the mark,
     * and only a discovery after that is news.
     */
    private var discoveryInstance: Int? = null
    private var celebratedDiscovery: Int? = null
    private var discoveryShown = 0

    private fun noteDiscovery() {
        val current = round ?: return
        val found = current.board.discovery
        if (discoveryInstance != current.instanceId) {
            discoveryInstance = current.instanceId
            celebratedDiscovery = found?.tMs
            discovery = null
            return
        }
        if (found == null || found.tMs == celebratedDiscovery) return
        celebratedDiscovery = found.tMs
        discovery = found
        discoveryShown += 1
        val shown = discoveryShown
        viewModelScope.launch {
            // Long enough to read a name and look up at whoever said it. It
            // outlasts both a guess toast and a sweep on purpose: this is the
            // moment of the round.
            delay(6_000)
            if (discoveryShown == shown) discovery = null
        }
    }

    /** Dismissed by tapping it, for anyone who has already read it. */
    fun clearDiscovery() { discovery = null }

    data class GuessToast(val id: Int, val text: String, val emphatic: Boolean)

    var guessToast by mutableStateOf<GuessToast?>(null); private set
    private var guessToastCount = 0

    // MARK: Typing

    /**
     * Who is mid-guess right now, by LiveKit identity, and when to stop
     * believing it.
     *
     * Peer to peer over LiveKit's data channel, never through the server.
     * This is the one kind of state in the game that is worthless a second
     * later: it does not belong in the event log, it must not bump the state
     * version, and nothing about it should reach the recording.
     */
    private var typingUntil by mutableStateOf<Map<String, Long>>(emptyMap())
    private var typingSweep: Job? = null
    private var lastTypingPing = 0L
    /** Whether THIS phone is mid-guess, for a game with no data channel. The
     *  poll reads it on its way out; there is no separate request. */
    private var polledTyping = false
    /** Who the server last said was typing, by participant id. Only ever
     *  populated in a game with no video call. */
    private var typingFromPoll by mutableStateOf<List<Int>>(emptyList())

    /** The names to put above the guess box, in a stable order. */
    val typingNames: List<String>
        get() {
            val now = System.currentTimeMillis()
            val live = typingUntil.filterValues { it > now }.keys.sorted().mapNotNull { knownName(it) }
            if (live.isNotEmpty()) return live
            // One or the other, never both: a video game has the data
            // channel and a video-less one has the poll.
            return typingFromPoll.mapNotNull { id ->
                state?.participants?.firstOrNull { it.id == id }?.displayName?.takeIf(String::isNotEmpty)
            }
        }

    /** Called as the guess field changes. Throttled, so holding a key down
     *  does not become a packet storm. */
    fun noteTyping(text: String) {
        if (round?.isLive != true) return
        if (text.isBlank()) {
            polledTyping = false
            sendTyping(false)
            lastTypingPing = 0L
            return
        }
        polledTyping = true
        val now = System.currentTimeMillis()
        if (now - lastTypingPing < TYPING_PING_MS) return
        lastTypingPing = now
        sendTyping(true)
    }

    /** They have stopped. Called on send and on dismiss, so the indicator
     *  goes the moment the guess does. */
    fun stoppedTyping() {
        lastTypingPing = 0L
        polledTyping = false
        typingFromPoll = typingFromPoll.filter { it != seat?.participantId }
        sendTyping(false)
    }

    private fun sendTyping(typing: Boolean) {
        val current = room ?: return
        viewModelScope.launch {
            runCatching {
                // Lossy on purpose. A typing dot is not worth a retransmit,
                // and reliable delivery would queue these behind the state
                // broadcasts that actually matter.
                current.localParticipant.publishData(
                    data = """{"typing":$typing}""".toByteArray(),
                    reliability = DataPublishReliability.LOSSY,
                    topic = TYPING_TOPIC,
                )
            }
        }
    }

    private fun handleTyping(json: String, identity: String?) {
        if (identity == null) return
        val typing = json.contains("true")
        typingUntil = if (typing) {
            startTypingSweep()
            typingUntil + (identity to System.currentTimeMillis() + TYPING_TTL_MS)
        } else {
            typingUntil - identity
        }
    }

    /** Expiry needs a clock of its own: nothing else redraws the screen when
     *  packets simply stop arriving, so without this the last "typing" would
     *  sit there until the next guess. */
    private fun startTypingSweep() {
        if (typingSweep?.isActive == true) return
        typingSweep = viewModelScope.launch {
            while (true) {
                delay(1000)
                val now = System.currentTimeMillis()
                typingUntil = typingUntil.filterValues { it > now }
                if (typingUntil.isEmpty()) return@launch
            }
        }
    }

    fun guess(raw: String) {
        stoppedTyping()
        val instanceId = round?.instanceId ?: return
        val current = seat ?: return
        error = null
        viewModelScope.launch {
            try {
                val result = Api.guess(current, instanceId, raw)
                if (seat?.code != current.code) return@launch
                lastGuess = result
                noteRejected(result, raw)
                showGuessToast(result, raw)
                // The chip is drawn from the board, and the board now rides
                // back on the answer. It used to take a second round trip to
                // fetch — most of a second, on a phone, of nothing happening
                // after you hit send, for a board the server had already
                // built.
                //
                // Still a refresh when it is absent, because a phone can be
                // newer than the server it is talking to.
                val next = result.state
                if (next != null) apply(next) else refresh()
            } catch (e: Exception) {
                error = Api.humanMessage(e)
            }
        }
    }

    /**
     * The last answer the list turned down, kept so the host can overrule it.
     *
     * Only for the host — nobody else has a decision to make — and only on an
     * unordered round of an AUTHORED category. A ranked round has no slot to
     * invent, and a football round has an authority: a miss on one is already
     * queued for a Wikipedia lookup that puts the player on the board if they
     * belong. Offering a vote next to that would let the host wave through a
     * wrong answer to a question with a right one.
     *
     * Cleared the moment it is used or the round moves on, so the button can
     * never be about a guess from two questions ago.
     */
    var rejectedGuess by mutableStateOf<String?>(null); private set

    private fun noteRejected(result: GuessResult, raw: String) {
        val board = round?.board ?: return
        if (isHost && !board.ordered && board.category != "football" && result.verdict == "miss") {
            rejectedGuess = raw
        }
    }

    fun allowRejectedGuess() {
        val instanceId = round?.instanceId ?: return
        val raw = rejectedGuess ?: return
        rejectedGuess = null
        act { Api.allowGuess(it, instanceId, raw) }
    }

    fun dismissRejectedGuess() { rejectedGuess = null }

    private fun showGuessToast(result: GuessResult, raw: String) {
        val text: String
        val emphatic: Boolean

        when (result.verdict) {
            // The board just turned a row green. Nothing to add.
            "hit" -> return
            "near" -> {
                val rank = result.rank ?: return
                text = buildString {
                    append(result.name ?: "That one")
                    append(" · ")
                    append(ordinal(rank))
                    result.value
                        ?.let { v -> placingStat(v, result.unit, round?.board?.metric) }
                        ?.let { append(", $it") }
                }
                emphatic = true
            }
            "duplicate" -> {
                text = "${result.name ?: raw} · already up there"
                emphatic = false
            }
            // Three different answers wearing one word. The database has
            // never heard of them; or it knows them and they do not qualify;
            // or it knows them because they were added AFTER this round was
            // frozen, in which case nothing can put them on this board.
            else -> {
                // Not "not on this list" when our records cannot back it.
                text = if (result.unconfirmed) "Can't confirm ${result.known ?: raw} either way"
                else result.known?.let { "$it is not on this list" }
                    // Not "no such player" \u2014 the server has just gone to look
                    // them up, and if they belong here they will land on the
                    // board in a few seconds and score. Saying they do not
                    // exist and then adding them is how this read as a bug.
                    ?: if (result.checking) "Never heard of \u201C$raw\u201D \u2014 looking them up"
                    // An authored round has no database to have never heard of
                    // them: the answers are a list somebody wrote, and a name
                    // that is not on it is simply not on it.
                    else if (round?.board?.category != "football") "\u201C$raw\u201D is not on this list"
                    else "No player called \u201C$raw\u201D"
                emphatic = false
            }
        }

        guessToastCount += 1
        val shown = GuessToast(guessToastCount, text, emphatic)
        guessToast = shown
        // Long enough to read a name and a number, short enough not to sit
        // over the board while the next guess is being shouted.
        viewModelScope.launch {
            delay(3_500)
            if (guessToast?.id == shown.id) guessToast = null
        }
    }

    // Posting bumps the room's version, so the message comes back through the
    // same refresh everything else does. Nothing is appended locally: one path
    // from the server's state to the screen, chat included.
    fun sendChat(body: String) {
        val text = body.trim()
        if (text.isEmpty()) return
        act { Api.sendChat(it, text) }
    }

    // Irreversible, so the UI confirms first — see RoomScreen. The server is
    // the one that decides what was missed; this does not guess at it.
    fun giveUp() {
        val instanceId = round?.instanceId ?: return
        act { Api.giveUp(it, instanceId) }
    }

    /** Look up the names this room did not recognise and add them, so the
     *  next game knows them. Explicitly asked for, never automatic: it
     *  fetches Wikipedia and writes new players into the database. */
    fun resolveReviews() = act { reportReviews(Api.resolveReviews(it)) }

    private fun reportReviews(result: ReviewResolution) {
        val text = when {
            result.added.isNotEmpty() -> "Added ${result.added.joinToString(", ")}"
            result.failed.isNotEmpty() -> "Could not find ${result.failed.joinToString(", ")}"
            result.alreadyKnown.isNotEmpty() -> "Already known: ${result.alreadyKnown.joinToString(", ")}"
            else -> "No unknown names to look up"
        }
        guessToastCount += 1
        val shown = GuessToast(guessToastCount, text, result.added.isNotEmpty())
        guessToast = shown
        viewModelScope.launch {
            delay(4_500)
            if (guessToast?.id == shown.id) guessToast = null
        }
    }

    fun takeHint(rank: Int) {
        val instanceId = round?.instanceId ?: return
        act { Api.hint(it, instanceId, rank) }
    }

    /** Give away the initials of an answer whose clue is already open. Like
     *  takeHint, nothing is read off the reply: the reveal lands in the event
     *  log and comes back in the next state, so the host's dialog fills in by
     *  the same path as everybody else's. */
    fun takeInitials(rank: Int) {
        val instanceId = round?.instanceId ?: return
        act { Api.initials(it, instanceId, rank) }
    }

    /** Host only. One more fact on a clue that is already up. */
    fun revealClueField(rank: Int, key: String) {
        val instanceId = round?.instanceId ?: return
        act { Api.clueField(it, instanceId, rank, key) }
    }

    // Ending the game used to leave the host sitting in the room it had just
    // ended: the server marked it ended, the next state still returned it,
    // and the screen did not change. Ending a game means leaving it.
    fun endGame() = act { Api.endRoom(it); leave(announce = false) }

    private fun act(body: suspend (Seat) -> Unit) {
        val current = seat ?: return
        error = null
        viewModelScope.launch {
            try {
                body(current)
                refresh()
            } catch (e: Exception) {
                if (seat?.code == current.code) error = Api.humanMessage(e)
            }
        }
    }

    override fun onCleared() {
        room?.disconnect()
        CallService.stop(getApplication())
        super.onCleared()
    }

    companion object {
        private const val ONBOARDED_KEY = "onboarded"

        fun onboardingDue(context: Context): Boolean {
            val prefs = context.getSharedPreferences("gtl", Context.MODE_PRIVATE)
            return !prefs.getBoolean(ONBOARDED_KEY, false) &&
                SeatStore.all(context).isEmpty() &&
                Push.displayName(context).isNullOrBlank()
        }

        /** The host's refresh token. Thirty days, and the reason a sign-in
         *  outlives the process — see [restoreSession]. In the app's own
         *  SharedPreferences, beside the device secret, which is private
         *  storage and the same place the rest of this phone's identity
         *  already lives. */
        const val AUTH_KEY = "auth.refresh"
        const val STATE_TOPIC = "gtl-state"
        const val TYPING_TOPIC = "gtl-typing"

        /** Long enough to cover a thinking pause, short enough that a dropped
         *  "stopped" packet clears on its own rather than leaving a ghost. */
        const val TYPING_TTL_MS = 5_000L

        /** One packet every couple of seconds, not one per keystroke. */
        const val TYPING_PING_MS = 2_000L
    }
}

/** 1st, 2nd, 3rd, 11th. Top level rather than a member because the toast and
 *  the near-miss tooltip have to say a placing the same way. */
internal fun ordinal(n: Int): String {
    val suffix = when {
        n % 100 in 11..13 -> "th"
        n % 10 == 1 -> "st"
        n % 10 == 2 -> "nd"
        n % 10 == 3 -> "rd"
        else -> "th"
    }
    return "$n$suffix"
}
