import UIKit
import AVFoundation
import Foundation
import LiveKit
import Observation

// Owns the room: the seat, the authoritative state, and the LiveKit connection
// that carries both the video and the server's state broadcasts.
//
// The contract matches the web harness exactly, and it is deliberate: a
// broadcast says only that the version moved, and the board on screen always
// came from GET /state. That keeps one code path from the event log to a
// board — the same fold the recorded video will be rendered from. A client
// that applied broadcasts directly would be a second implementation of that
// fold, free to drift, and nobody would notice until a recording showed
// something the players never saw.
@MainActor
@Observable
final class RoomStore {
    enum Phase: Equatable {
        case lobby
        case inRoom
    }

    private(set) var phase: Phase = .lobby

    /// Whether the introduction is on screen.
    ///
    /// Shown once, to a phone that has never played: one that already knows
    /// its owner's name, or is holding a seat, does not need the game
    /// explained to it. The lobby can bring it back.
    private(set) var showingOnboarding = !UserDefaults.standard.bool(forKey: onboardedKey)
        && PushStore.shared.savedDisplayName == nil
        && SeatStore.all.isEmpty
    private static let onboardedKey = "gtl.onboarded"
    /// In a room, but still on the introduction's invite step. The call and
    /// the notification prompt wait until the room is actually on screen.
    private var arrivalPending = false
    private(set) var seat: Seat?
    /// Setting this renames the tiles, because that is where their names come
    /// from. LiveKit fires nothing when a participant's name turns up, so
    /// without this a tile that connected nameless stays nameless until a
    /// track event happens to redraw it — and a player with their camera off
    /// never produces one.
    private(set) var state: RoomState? {
        didSet {
            if room != nil { refreshTiles() }
            noteDiscovery()
            noteSweep()
        }
    }

    /// The discovery currently being celebrated, or nil.
    ///
    /// Naming a player nobody had ever recorded is the rarest thing that
    /// happens in a round, and it used to look exactly like any other correct
    /// answer: a row turns green and the game says nothing. This is the
    /// trophy.
    private(set) var discovery: Discovery?
    /// Which round we have seen a board for, and the discovery it already had
    /// when we first saw it.
    ///
    /// Joining a room halfway through must not replay somebody else's trophy
    /// as if it had just happened — the first board of a round sets the mark,
    /// and only a discovery AFTER that is news.
    private var discoveryInstance: Int?
    private var celebratedDiscovery: Int?

    private func noteDiscovery() {
        guard let round = state?.round else { return }
        let found = round.board.discovery
        if discoveryInstance != round.instanceId {
            discoveryInstance = round.instanceId
            celebratedDiscovery = found?.tMs
            discovery = nil
            return
        }
        guard let found, found.tMs != celebratedDiscovery else { return }
        celebratedDiscovery = found.tMs
        discovery = found
        UINotificationFeedbackGenerator().notificationOccurred(.success)

        // Long enough to read a name and look up at whoever said it. It
        // outlasts a guess toast on purpose: this is the moment of the round.
        let shown = found.tMs
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
            guard let self, self.discovery?.tMs == shown else { return }
            self.discovery = nil
        }
    }

    /// Dismissed by tapping it, for anyone who has already read it.
    func clearDiscovery() { discovery = nil }

    /// The sweep currently being celebrated, or nil.
    ///
    /// One surname, several players. The server has always scored it; this is
    /// the room being told, because two rows going green together is the best
    /// guess anybody makes in a round and it used to pass without comment.
    private(set) var sweep: Sweep?
    /// The same two marks `discovery` keeps, for the same reason: joining a
    /// room halfway through must not replay somebody else's moment as if it
    /// had just happened. The first board of a round sets the mark; only a
    /// sweep after that is news.
    private var sweepInstance: Int?
    private var celebratedSweep: Int?

    private func noteSweep() {
        guard let round = state?.round else { return }
        let took = round.board.sweep
        if sweepInstance != round.instanceId {
            sweepInstance = round.instanceId
            celebratedSweep = took?.tMs
            sweep = nil
            return
        }
        guard let took, took.tMs != celebratedSweep else { return }
        celebratedSweep = took.tMs
        // A discovery outranks it. The two cannot be caused by the same
        // guess — a correction places the one player it was given — but a
        // trophy still on screen is not to be shoved aside by the banner
        // that happened next.
        guard discovery == nil else { return }
        sweep = took
        UINotificationFeedbackGenerator().notificationOccurred(.success)

        let shown = took.tMs
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, self.sweep?.tMs == shown else { return }
            self.sweep = nil
        }
    }

    /// Dismissed by tapping it, as the discovery banner is.
    func clearSweep() { sweep = nil }
    private(set) var tiles: [Tile] = []

    /// Whether this game is a video call at all.
    ///
    /// Decided by the host when the room was created and never changed. False
    /// means no LiveKit connection is ever made — no token, no WebRTC, no
    /// camera, no microphone — so there is nothing to turn on later either.
    ///
    /// Defaults to true for a room described by a server older than the flag.
    var videoEnabled: Bool { state?.video ?? true }

    /// Whether to ask the server to hold the poll open until something
    /// happens. Always, now.
    ///
    /// This used to be "only when the LiveKit data channel is down", on the
    /// reasoning that a live channel already pushes every change and polling
    /// is then just a backstop. The reasoning is sound and the conclusion was
    /// still wrong, because it makes the channel a single point of failure:
    /// one dropped broadcast and the room goes quiet for the whole ten-second
    /// backstop, which in a party game reads as the app being broken.
    ///
    /// A held request is not a second transport competing with the channel,
    /// it is the same answer arriving by another road. It costs less than the
    /// poll it replaces -- nothing at all while nothing happens, instead of a
    /// 7.9KB snapshot every ten seconds saying so -- and it returns the
    /// instant the room's version moves. Whichever road gets there first
    /// wins; the loser's copy lands on state it already agrees with.
    var holdsRequests: Bool { true }

    /// A code pulled out of an invite link and not yet used. The lobby reads
    /// it, so a link lands you on "type your name" rather than joining under
    /// whatever name happened to be in the field.
    var pendingJoinCode: String?

    /// The one-time launch restore, held so the two callers that need it to
    /// have happened can await the same work instead of racing it.
    private var launchTask: Task<Void, Never>?

    /// The host's bearer token for this hour. Set by signing in, and by the
    /// refresh at launch that makes a sign-in outlive the process. See
    /// SessionStore.
    private(set) var accessToken: String?
    var error: String?
    var videoNote: String?
    var lastGuess: GuessResult?

    /// What to say about the last guess, when the board cannot say it.
    ///
    /// A hit needs nothing — a row turns green. Everything else does: a near
    /// miss where they placed, a duplicate that it is already up there, and a
    /// miss that the name was not recognised AT ALL. That last one was silent
    /// until now, which is indistinguishable from the app being broken: you
    /// type a name, feel a buzz, and nothing happens.
    private(set) var guessToast: GuessToast?
    private var guessToastCount = 0

    struct GuessToast: Equatable, Identifiable {
        let id: Int
        let text: String
        /// Near misses shout; the rest murmur. Being close is news, being
        /// wrong is just an answer.
        let emphatic: Bool
    }

    // Stored, not computed from LiveKit. @Observable tracks this object's own
    // properties; it cannot see into room.localParticipant, so a computed
    // version read the truth and then never told SwiftUI it had changed — the
    // buttons sat there showing the old state however often you tapped them.
    private(set) var cameraOn = false
    private(set) var microphoneOn = false

    // Set the instant a control is tapped, so the button can acknowledge the
    // tap before the work behind it is done. Turning a camera on is a possible
    // reconnect, a possible permission prompt and a publish — comfortably over
    // a second — and for all of it the icon sat exactly as it was. That reads
    // as a button that missed the tap, so you tap it again, and the second tap
    // queued another round of the same work behind the first.
    private(set) var cameraBusy = false
    private(set) var microphoneBusy = false

    /// Players this viewer has blocked, by LiveKit identity.
    ///
    /// Blocking is local and immediate: it unsubscribes from their tracks, so
    /// their video and audio stop arriving at this device entirely. Nothing is
    /// sent to the server and nobody else's screen changes — which is the
    /// point. You should not have to ask anyone's permission to stop looking
    /// at someone, and it works even when the person you want to block is the
    /// host.
    private(set) var blocked: Set<String> = []

    /// The version already on screen. Anything higher means we are behind;
    /// anything lower is an out-of-order message to ignore.
    private var version = 0
    private var room: Room?
    private var poller: Task<Void, Never>?

    // The tile carries the TRACK, not just the participant.
    //
    // It used to compare equal on id and name alone, while TileView read
    // `participant.firstCameraVideoTrack` inside its body. SwiftUI uses
    // Equatable to decide whether a body needs re-running at all, so when a
    // camera started publishing the tiles still compared equal, the body was
    // skipped, and the track that had just arrived was never read. Nothing
    // ever appeared.
    //
    // Android had the identical bug for the identical reason — equality that
    // ignored the one thing that changes.
    struct Tile: Identifiable, Equatable {
        let id: String
        let name: String
        let isLocal: Bool
        let track: VideoTrack?
        let participant: Participant
        /// Blocked by THIS viewer. Nobody else's screen changes.
        let isBlocked: Bool

        /// The server's participant row, which is what every room endpoint is
        /// keyed on. LiveKit identities are minted as "p<id>" precisely so
        /// this is possible — see the livekit-token route.
        var participantId: Int? {
            guard id.hasPrefix("p") else { return nil }
            return Int(id.dropFirst())
        }

        static func == (a: Tile, b: Tile) -> Bool {
            a.id == b.id && a.name == b.name && a.track === b.track && a.isBlocked == b.isBlocked
        }
    }

    var me: RoomParticipant? {
        guard let seat else { return nil }
        return state?.participants.first { $0.id == seat.participantId }
    }

    var isHost: Bool { me?.isHost == true }
    var round: RoomRound? { state?.round }

    /// Who a participant id belongs to, for the things that name a player
    /// rather than draw their tile — the guess feed, and the recording after
    /// it. "You" for your own, because a feed of your own name reads oddly
    /// when four of the eight rows are yours.
    func displayName(ofParticipant id: Int?) -> String? {
        guard let id else { return nil }
        if id == seat?.participantId { return "You" }
        let name = state?.participants.first { $0.id == id }?.displayName
        return name?.isEmpty == false ? name : nil
    }

    // MARK: - Invite links

    /// The invite. One shape across all three clients — /join/<CODE> — because
    /// it is also what the website routes and what the two association files
    /// claim. A link that opens the app on one platform and the website on the
    /// other would be the same bug twice.
    var inviteLink: URL? {
        guard let code = state?.code else { return nil }
        return URL(string: "https://guessthelist.xyz/join/\(code)")
    }

    /// Handle https://guessthelist.xyz/join/<CODE>. Anything else is ignored
    /// rather than guessed at.
    func handleInvite(_ url: URL) {
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.first == "join", let code = parts.dropFirst().first else { return }
        let cleaned = code.uppercased().filter { $0.isLetter || $0.isNumber }
        guard !cleaned.isEmpty else { return }

        // Somebody who tapped a mate's link is here to join that game, not to
        // be taught how to host one. Not marked as seen, so the introduction
        // is still there the next time they open the app on their own.
        showingOnboarding = false

        // An invite is a move, not a notification.
        //
        // Only the lobby reads a pending code, so a link tapped while you were
        // in a room went nowhere at all — it set a value on a screen that was
        // not on screen, and you sat in the old game wondering why the link was
        // broken. That is at its worst in the one case it matters most: the
        // room you are in has stopped working and somebody has sent you a new
        // one, which is the whole reason they sent it.
        //
        // A link to the room you are already in stays a no-op, because that is
        // what tapping your own invite should do.
        //
        // All of it behind `launch()`, which is the fix for the host who taps
        // a notification and arrives as a stranger. A tap that LAUNCHES the
        // app delivers the invite within a frame or two, while the sign-in
        // refresh and the seat restore are still round-tripping — so the
        // lobby auto-joined with no bearer token and no idea a seat was on its
        // way back. Both answers arrive first now, whatever order the two
        // SwiftUI callbacks fire in.
        Task {
            await launch()
            guard cleaned != state?.code else { return arrive() }
            // A game they already have a seat in is switched to, and the one
            // they were looking at is put down rather than left. Leaving it
            // used to be how this worked, when there was only ever one.
            if let held = SeatStore.all.first(where: { $0.code == cleaned }),
               await open(held, quietly: true) { return }
            if phase == .inRoom { putDownRoom() }
            pendingJoinCode = cleaned
        }
    }

    // MARK: - Launch

    /// Everything that has to be true before the app can act on an invite:
    /// who this person is, and whether they are already in a game.
    ///
    /// Idempotent and awaitable by anyone, because the two callers race. The
    /// app's `.task` starts it; `handleInvite` waits on the same work rather
    /// than starting a second copy of it.
    func launch() async {
        if launchTask == nil {
            launchTask = Task { [weak self] in
                // Sign-in first. The seat restore does not need it, but the
                // join that may follow does, and ordering them is free.
                await self?.restoreSession()
                await self?.restoreSeat()
            }
        }
        await launchTask?.value
    }

    /// Turn a stored refresh token back into a signed-in host.
    ///
    /// Failure is silent on purpose. A host who is not signed in is the lobby
    /// as it has always been — an email and a password — and a red line across
    /// it at launch would be the app reporting a password nobody has typed.
    private func restoreSession() async {
        guard let stored = SessionStore.load() else { return }
        do {
            let pair = try await API.refreshSession(refreshToken: stored)
            signedIn(pair)
        } catch let failure as API.Failure where failure.fromServer && failure.status == 401 {
            // Our own server, not the edge in front of it, saying this token
            // is spent or expired. Keeping it would present it again next
            // launch, and a second presentation of a spent token is what the
            // server reads as a leak.
            SessionStore.clear()
        } catch {
            // Probably the network. Keep the token and try again next launch,
            // rather than signing the host out because a train went into a
            // tunnel.
        }
    }

    /// One place where a token pair becomes a session, so the refresh half is
    /// never the thing somebody forgets to store.
    func signedIn(_ pair: TokenPair) {
        accessToken = pair.accessToken
        SessionStore.save(pair.refreshToken)
    }

    // MARK: - Entering and leaving

    func openOnboarding() { showingOnboarding = true }

    func finishOnboarding() {
        UserDefaults.standard.set(true, forKey: Self.onboardedKey)
        showingOnboarding = false
        arrive()
    }

    /// Create the introduction's first game: a room, with its round lined up.
    ///
    /// Marked as seen here rather than at the end. Sharing the invite means
    /// leaving for another app, and a host iOS kills while they are in
    /// WhatsApp must come back to their room, not to the first slide.
    ///
    /// - Returns: whether the round is waiting. Answered rather than left in
    ///   `error`, which the next poll to get through clears.
    func hostFirstGame(_ joined: JoinedRoom, roundId: Int) async -> Bool {
        enter(joined, settingUp: true)
        UserDefaults.standard.set(true, forKey: Self.onboardedKey)
        await freezeRound(roundId: roundId)
        return pendingInstanceId != nil
    }

    /// The half of entering a room that puts something in front of the player.
    private func arrive() {
        guard arrivalPending else { return }
        arrivalPending = false
        guard phase == .inRoom else { return }
        Task { await connectMedia() }
        Task { await armNotifications() }
    }

    func enter(_ joined: JoinedRoom, settingUp: Bool = false) {
        if phase == .inRoom, seat?.code != joined.code { putDownRoom() }
        let seat = Seat(code: joined.code, participantId: joined.participantId, token: joined.participantToken)
        self.seat = seat
        self.state = joined.state
        self.version = joined.stateVersion
        self.phase = .inRoom
        SeatStore.save(seat)
        startPolling()
        arrivalPending = true
        if !settingUp { arrive() }
    }

    /// Ask for notifications, and register this phone.
    ///
    /// Done from a room, because that is the first moment "we'll tell you when
    /// the next game starts" explains itself. iOS gives one chance at that
    /// prompt — declined, it never comes back without a trip to Settings — so
    /// it is not spent on a cold launch before the person has seen what the
    /// app is.
    ///
    /// The sync afterwards is what registers a guest's phone: it needs the
    /// participant token of a game they are in, and they have one now.
    ///
    /// Called from BOTH ways into a room. It used to live inline in enter(),
    /// which is the fresh-join path only, so anybody whose seat was restored
    /// from a previous launch walked straight back into the room and was never
    /// asked and never registered — and since the prompt is the visible part,
    /// it looked like notifications were simply broken. That is the shape the
    /// first real report of this took: a phone holding a seat, no asked flag,
    /// no device row, and nothing anywhere saying why.
    private func armNotifications() async {
        await PushStore.shared.enableIfNeeded()
        await PushStore.shared.sync()
    }

    // Leave the screen FIRST, then tell the network. Everything that was once
    // above this line — the leave call, LiveKit's disconnect — waits on
    // something that can hang, and while it hung the button looked broken:
    // you tapped Leave and sat in the room.
    //
    // Going to the lobby is not a request that can fail, so it does not wait
    // on anything that can.
    func exit(announce: Bool = true) async {
        let leaving = seat
        let call = clearRoom()
        if let leaving { SeatStore.remove(code: leaving.code) }
        if announce, let leaving { try? await API.leave(seat: leaving) }
        await call?.disconnect()
    }

    /// Look away from this game without leaving it. The seat is kept, so the
    /// turn still comes round and the game is still on the list.
    func putDownRoom() {
        let call = clearRoom()
        SeatStore.putDown()
        Task { await call?.disconnect() }
    }

    /// Take the room off the screen, and hand back the call to hang up.
    private func clearRoom() -> Room? {
        let call = room
        poller?.cancel()
        poller = nil
        room = nil
        tiles = []
        seat = nil
        state = nil
        version = 0
        phase = .lobby
        arrivalPending = false
        holdDropped = false
        cameraOn = false
        microphoneOn = false
        videoNote = nil
        rejectedGuess = nil
        guessToast = nil
        typingUntil = [:]
        typingFromPoll = []
        return call
    }

    // MARK: - Every game this person is in

    private(set) var rooms: [RoomSummary] = []

    /// Ask the server, which knows about games this phone has forgotten — a
    /// host's other handset, a reinstall — and hands back a live token for
    /// each. Failure leaves the last list up: it is a menu, not an alarm.
    func loadRooms() async {
        guard let found = try? await API.myRooms(
            tokens: SeatStore.all.map(\.token),
            deviceSecret: PushStore.shared.secret, accessToken: accessToken
        ) else { return }
        rooms = found
        // A seat the server no longer lists is one that has ended or been
        // taken away. Not the one on screen, whose own poll will say so.
        let codes = Set(found.map(\.code))
        for held in SeatStore.all where !codes.contains(held.code) && held.code != seat?.code {
            SeatStore.remove(code: held.code)
        }
    }

    /// Put another game on screen. The one being looked at stays up until the
    /// new one has answered, so a tap on a bad connection costs nothing.
    @discardableResult
    func open(_ next: Seat, quietly: Bool = false) async -> Bool {
        guard next.code != seat?.code else { return true }
        do {
            let fresh = try await API.roomState(seat: next)
            // A seat in a game that is already over is rubbish to throw away,
            // not a room to walk back into. Restoring it anyway put the room on
            // screen for one poll and then reported "the host ended the game" —
            // a true sentence about a game you left, landing on the lobby just
            // as you tapped an invite to a new one, where it reads as a verdict
            // on the link you just opened.
            guard fresh.status != "ended" else {
                SeatStore.remove(code: next.code)
                if !quietly { error = "That game has finished." }
                return false
            }
            if phase == .inRoom { putDownRoom() }
            error = nil
            // Same renewal as the poll: a seat reopened a few hours before it
            // would have expired gets another day, rather than a game that
            // starts fine and drops everyone twenty minutes in.
            let seat = Seat(code: next.code, participantId: next.participantId,
                            token: fresh.participantToken ?? next.token)
            self.seat = seat
            SeatStore.save(seat)
            state = fresh
            version = fresh.stateVersion
            phase = .inRoom
            startPolling()
            // Before the media connect, which is slow and can fail: this is
            // the one chance a returning player gets, and it must not be
            // behind anything that might not finish.
            Task { await armNotifications() }
            Task { await connectMedia() }
            return true
        } catch let failure as API.Failure where failure.isGone {
            SeatStore.remove(code: next.code)
            if !quietly { error = "That room is no longer available." }
        } catch {
            // Probably the network; the stored seat is kept for next time.
            if !quietly { self.error = API.humanMessage(error) }
        }
        return false
    }

    /// Restore a seat kept from a previous launch, if the server still knows it.
    func restoreSeat() async {
        guard let saved = SeatStore.load() else { return }
        await open(saved, quietly: true)
    }

    // MARK: - State

    /// - Parameter holding: let the server keep the request open until the
    ///   room changes. Only the poll loop does this, and only where it is the
    ///   transport: every other caller wants the state as it stands now, and
    ///   would otherwise block on somebody else taking their turn.
    /// Set when a held request came back as a network fault rather than an
    /// answer, which is not the same thing as being offline.
    ///
    /// A hold is a request deliberately left open for up to 25 seconds with
    /// no bytes on it. Anything between here and the server is entitled to
    /// take a silent connection for a dead one and close it -- an edge proxy
    /// reaping idle sockets, a deploy swapping the process out from under the
    /// waiters, a phone changing network. The client cannot tell that apart
    /// from the cable being out, and it used to call every one of them "can't
    /// reach the game" under a board that was working perfectly.
    ///
    /// So a failed hold accuses nobody. It asks the next poll not to hold,
    /// and that one answers the question honestly: a plain request either
    /// returns, which proves the hold was the only casualty, or fails fast,
    /// which is a real connection problem and says so.
    private var holdDropped = false

    func refresh(holding: Bool = false) async {
        guard let seat else { return }
        // One straight question after a dropped hold, then back to holding.
        let holding = holding && !holdDropped
        do {
            // Only where the poll is the transport. In a video game LiveKit
            // carries this, and saying it twice would have the server's
            // answer fighting the data channel's.
            let next = try await API.roomState(
                seat: seat,
                typing: videoEnabled ? nil : polledTyping,
                since: holding ? version : nil,
            )
            // Another game went on screen while this one was answering.
            guard self.seat?.code == seat.code else { return }
            // Renew the seat before anything else can fail. The token has a
            // life of a day and the poll runs every ten seconds, so a game
            // that stays open overnight carries on rather than telling four
            // people the room has gone.
            if let renewed = next.participantToken, renewed != seat.token {
                let fresh = Seat(code: seat.code, participantId: seat.participantId, token: renewed)
                self.seat = fresh
                SeatStore.save(fresh)
            }
            // A poll that gets through retires whatever the last one said.
            // Without this, "Reconnecting…" outlives the reconnection.
            if error != nil { error = nil }
            // Before the version gate: who is typing is not part of the
            // state the version describes, and a poll that arrives with
            // nothing new to say still carries fresh dots.
            if !videoEnabled { typingFromPoll = next.typing ?? [] }
            await apply(next)
            holdDropped = false
        } catch where self.seat?.code != seat.code {
            // Nobody is looking at that game any more, and its troubles are
            // not news about the one they are looking at.
        } catch let failure as API.Failure where failure.isGone {
            error = "That room is no longer available."
            await exit(announce: false)
        } catch is URLError where holding {
            // See holdDropped. Say nothing; ask the next poll plainly.
            holdDropped = true
        } catch {
            // Everything else, the edge answering for the server mid-deploy
            // included, is phrased by humanMessage — the only thing allowed to
            // put words on that line.
            self.error = API.humanMessage(error)
        }
    }

    /// Take a snapshot the server built and make it the board on screen.
    ///
    /// Its own method because a poll is no longer the only thing that brings
    /// one: a guess now comes back WITH the board it changed, which is the
    /// round trip the guesser was waiting through. Both paths have to apply
    /// it identically — the version gate above all, or a snapshot arriving
    /// out of order would walk the board backwards.
    private func apply(_ next: RoomState) async {
        guard next.code == seat?.code, next.stateVersion >= version else { return }
        version = next.stateVersion
        state = next
        // The host ended it. Everyone else finds out here, on the next
        // poll or the next broadcast, rather than staying in a room that
        // no longer exists.
        if next.status == "ended" {
            error = "The host ended the game."
            await exit(announce: false)
        }
    }

    // The transport. Every change reaches the phone either by the LiveKit
    // data channel or by a held request returning, whichever is first, so
    // neither one going quiet takes the room with it.
    private func startPolling() {
        poller?.cancel()
        poller = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh(holding: await self?.holdsRequests ?? true)
                // A held request has already waited -- it returned because
                // something happened, or because the hold ran out -- so going
                // straight round again is not a busy loop, it is the next
                // hold. The short sleep is only there so a server that starts
                // answering instantly (an older build, an error) cannot spin
                // this into a hot loop.
                try? await Task.sleep(for: .seconds(0.15))
            }
        }
    }

    // MARK: - Media

    @discardableResult
    private func connectMedia() async -> Bool {
        // Nothing to dial. The server refuses to mint a token for one of
        // these rooms, so asking would be a round trip to a 409 — and this
        // runs on every join and every resume.
        guard videoEnabled else { return false }
        guard let seat else { return false }
        let credentials: LivekitCredentials
        do {
            credentials = try await API.livekitCredentials(seat: seat)
        } catch {
            print("[Room] livekit credentials failed: \(error)")
            videoNote = "Video isn't available right now."
            return false
        }

        guard self.seat?.code == seat.code else { return false }
        let room = Room(delegate: self)
        self.room = room
        do {
            // Connect first, permissions second. The data channel carries the
            // state broadcasts, so the game has to keep working for someone
            // who says no to the camera — or who is still reading the prompt.
            try await room.connect(url: credentials.url, token: credentials.token)
        } catch {
            // Drop the half-built room. Keeping it was what turned a failed
            // connection into "Invalid state (Publisher is nil)" later on:
            // the camera button found a room, published into it, and the SDK
            // complained about the transport that connect never built. The
            // real fault was here, several minutes earlier.
            guard self.room === room else { return false }
            self.room = nil
            await room.disconnect()
            print("[Room] livekit connect failed: \(error)")
            videoNote = "Couldn't connect the video call."
            refreshTiles()
            return false
        }

        // Put down while it was connecting, so there is nobody to be heard by.
        guard self.room === room else {
            await room.disconnect()
            return false
        }

        // You arrive muted with your camera off, and turn them on when you are
        // ready. Joining a call already broadcasting is how people end up on
        // camera before they meant to be.
        //
        // Nothing is asked for here either: setCamera and setMicrophone each
        // await the permission prompt before publishing, so the prompt arrives
        // when you tap the button and means what it says.
        syncMediaState()
        refreshTiles()
        return true
    }

    /// A room object is not a connection. Publishing needs the transport that
    /// `connect` builds, and a room that failed, dropped or is still
    /// reconnecting has none — so the camera and mic ask for one here rather
    /// than finding out from the SDK.
    private func ensureMediaConnected() async -> Bool {
        if let room, room.connectionState == .connected { return true }
        if let room, room.connectionState == .connecting || room.connectionState == .reconnecting {
            videoNote = "Still connecting to the call — try again in a moment."
            return false
        }
        if let room {
            self.room = nil
            await room.disconnect()
        }
        return await connectMedia()
    }

    /// Whether the camera was on when the app went off screen, so returning
    /// can put it back exactly as it was found.
    private var cameraBeforeBackground = false

    /// Going off screen keeps the call; it just stops the camera.
    ///
    /// iOS interrupts the capture session the moment the app is no longer on
    /// screen, and the published track does not go with it — everyone else's
    /// view of you freezes on your last frame and holds it. The room then
    /// watches a still photograph it believes is live, which is worse than
    /// seeing a camera-off tile, because a camera-off tile is true.
    ///
    /// It also keeps the background state honest. `UIBackgroundModes` claims
    /// `audio` and nothing else, so audio is the only thing iOS will let run
    /// out here; a video track left publishing is work the system has already
    /// decided not to do.
    ///
    /// The microphone is deliberately left alone. Carrying on talking with the
    /// phone in your pocket is the point of the whole exercise.
    func enterBackground() async {
        cameraBeforeBackground = cameraOn
        if cameraOn { await setCamera(false) }
    }

    func enterForeground() async {
        guard cameraBeforeBackground else { return }
        cameraBeforeBackground = false
        await setCamera(true)
    }

    private func permissionNote(camera: Bool, microphone: Bool) -> String? {
        switch (camera, microphone) {
        case (true, true): return nil
        case (false, false): return "Camera and mic are off — turn them on in Settings."
        case (false, true): return "Camera is off — turn it on in Settings."
        case (true, false): return "Mic is off — turn it on in Settings."
        }
    }

    /// Publish, and if the transport turns out not to be there, rebuild the
    /// connection and publish once more.
    ///
    /// `connectionState == .connected` is not a promise that there is anything
    /// to publish into. The SDK closes its transports and builds new ones
    /// around a full reconnect — which is what backgrounding the app and
    /// coming back to it causes — and a publish landing in that gap throws
    /// "Invalid state (Publisher is nil)" from `requirePublisher()`. Nothing
    /// announces the gap, so attempting the publish is the only way to find
    /// it, and a fresh connection is the only way out of it.
    ///
    /// Only `.invalidState` is retried. A camera that is genuinely broken
    /// should say so the first time, not spend a reconnect finding out twice.
    private func publishing(_ work: (LocalParticipant) async throws -> Void) async throws {
        guard let room else { return }
        do {
            try await work(room.localParticipant)
        } catch let error as LiveKitError where error.type == .invalidState {
            self.room = nil
            await room.disconnect()
            guard await connectMedia(), let rebuilt = self.room else { throw error }
            try await work(rebuilt.localParticipant)
        }
    }

    func setCamera(_ on: Bool) async {
        // One tap at a time. Without this the taps that the old, unresponsive
        // button invited each started their own reconnect-and-publish.
        guard !cameraBusy else { return }
        cameraBusy = true
        defer { cameraBusy = false }

        // Turning it on is the first time permission is needed, now that the
        // app no longer asks at connect. Denied and not-yet-asked need
        // different messages: one is a trip to Settings, the other is just a
        // prompt that has not been answered.
        if on {
            switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .denied, .restricted:
                videoNote = "Camera is blocked — allow it for Tenable in Settings."
                return
            case .notDetermined:
                guard await AVCaptureDevice.requestAccess(for: .video) else {
                    videoNote = "Camera is off — you declined the prompt."
                    return
                }
            default:
                break
            }
        }
        // Asked for after the permission prompt, not before: a reconnect takes
        // a second or two, and there is no point spending it for someone who
        // is about to tap Don't Allow.
        guard await ensureMediaConnected() else { return }
        do {
            try await publishing { try await $0.setCamera(enabled: on) }
            if on { videoNote = nil }
        } catch {
            print("[Room] camera publish failed: \(error)")
            videoNote = "Could not \(on ? "start" : "stop") your camera."
        }
        syncMediaState()
        refreshTiles()
    }

    func setMicrophone(_ on: Bool) async {
        guard !microphoneBusy else { return }
        microphoneBusy = true
        defer { microphoneBusy = false }

        if on {
            switch AVCaptureDevice.authorizationStatus(for: .audio) {
            case .denied, .restricted:
                videoNote = "Mic is blocked — allow it for Tenable in Settings."
                return
            case .notDetermined:
                guard await AVCaptureDevice.requestAccess(for: .audio) else {
                    videoNote = "Mic is off — you declined the prompt."
                    return
                }
            default:
                break
            }
        }
        guard await ensureMediaConnected() else { return }
        do {
            try await publishing { try await $0.setMicrophone(enabled: on) }
            if on { videoNote = nil }
        } catch {
            print("[Room] mic publish failed: \(error)")
            videoNote = "Could not \(on ? "unmute" : "mute")."
        }
        syncMediaState()
        refreshTiles()
    }

    // MARK: - Blocking, reporting, removing

    /// Stop (or resume) receiving someone's video and audio on this device.
    func toggleBlock(_ tile: Tile) async {
        guard !tile.isLocal, let remote = tile.participant as? RemoteParticipant else { return }
        let blocking = !blocked.contains(tile.id)
        if blocking { blocked.insert(tile.id) } else { blocked.remove(tile.id) }

        // Unsubscribing, not muting locally: the track stops being delivered
        // at all, so a blocked player costs no bandwidth and cannot reappear
        // because some view read the publication directly.
        for publication in remote.trackPublications.values {
            guard let publication = publication as? RemoteTrackPublication else { continue }
            try? await publication.set(subscribed: !blocking)
        }
        refreshTiles()
    }

    /// File a report against another player.
    func report(_ tile: Tile, reason: String) async {
        guard let seat, let id = tile.participantId else { return }
        do {
            try await API.report(seat: seat, participantId: id, reason: reason)
            videoNote = "Reported. Block them too if you don't want to see or hear them."
        } catch {
            self.error = API.humanMessage(error)
        }
    }

    /// Host only: revoke their seat and cut their call.
    func removePlayer(_ tile: Tile) async {
        guard let id = tile.participantId else { return }
        await removeParticipant(id: id)
    }

    /// The same removal, named by seat rather than by face. A room with video
    /// off has no tile to long-press, and the players band is the only place
    /// the host can get at a seat that should not be there — an abandoned one
    /// from a phone that reinstalled, say, which is a card nobody is sitting
    /// in and nobody can clear.
    func removeParticipant(id: Int) async {
        guard let seat else { return }
        do {
            try await API.removePlayer(seat: seat, participantId: id)
            await refresh()
        } catch {
            self.error = API.humanMessage(error)
        }
    }

    /// Read LiveKit's truth into our own observable properties. Called after
    /// every toggle and on every track event, because a track can also be
    /// stopped from outside this app.
    private func syncMediaState() {
        cameraOn = room?.localParticipant.isCameraEnabled() ?? false
        microphoneOn = room?.localParticipant.isMicrophoneEnabled() ?? false
    }

    /// The display name the server has for a LiveKit identity, or nil if this
    /// is not one of ours. Identities are "p<participant id>" — see the
    /// livekit-token route, which mints them that way for exactly this.
    private func knownName(forIdentity identity: String?) -> String? {
        guard let identity, identity.hasPrefix("p"), let id = Int(identity.dropFirst()) else { return nil }
        let name = state?.participants.first { $0.id == id }?.displayName
        return name?.isEmpty == false ? name : nil
    }

    fileprivate func refreshTiles() {
        guard let room else { tiles = []; cameraOn = false; microphoneOn = false; return }
        cameraOn = room.localParticipant.isCameraEnabled()
        microphoneOn = room.localParticipant.isMicrophoneEnabled()
        let everyone: [Participant] = [room.localParticipant] + Array(room.remoteParticipants.values)
        tiles = everyone.map { participant in
            let isLocal = participant is LocalParticipant
            let identity = participant.identity?.stringValue
            // The server is what knows who is in this room. LiveKit's own name
            // is a convenience that arrives with the connection and can come
            // back empty after one is resumed — which is what backgrounding
            // the app did: the other player's tile came back as "?" and stayed
            // that way, because nothing redraws a tile whose camera is off.
            //
            // Identities are minted as "p<participant id>" precisely so a tile
            // can be matched to the room state, so look the name up there
            // first and keep LiveKit's as the fallback rather than the source.
            let fallbackId = isLocal ? "me" : UUID().uuidString
            return Tile(
                id: identity ?? fallbackId,
                name: knownName(forIdentity: identity)
                    ?? (participant.name?.isEmpty == false ? participant.name : nil)
                    ?? (isLocal ? me?.displayName : nil)
                    ?? identity
                    ?? "?",
                isLocal: isLocal,
                track: participant.firstCameraVideoTrack,
                participant: participant,
                isBlocked: blocked.contains(participant.identity?.stringValue ?? "")
            )
        }
    }

    fileprivate func handleBroadcast(_ data: Data) {
        struct Broadcast: Decodable { let stateVersion: Int }
        guard let message = try? JSONDecoder().decode(Broadcast.self, from: data) else { return }
        guard message.stateVersion > version else { return }
        Task { await refresh() }
    }

    // MARK: - Host actions

    func freezeRound(roundId: Int) async {
        // A new round is a new argument. Whatever the last one turned down is
        // no longer anybody's decision to make.
        rejectedGuess = nil
        await act { seat in _ = try await API.freezeRound(seat: seat, roundId: roundId) }
    }

    /// The round WAITING to be started, which is not always the one on the
    /// board: after a round finishes the board keeps its answers up while the
    /// next one is lined up.
    var pendingInstanceId: Int? { state?.pendingInstanceId }

    func startRound() async {
        guard let instanceId = pendingInstanceId else { return }
        await act { seat in _ = try await API.startRound(seat: seat, instanceId: instanceId) }
    }

    // MARK: Turns and lives

    var takingTurns: Bool { state?.mode == .turns }

    /// Whether a guess from this phone would be accepted right now.
    var canGuess: Bool {
        guard let round, round.isLive else { return false }
        return !takingTurns || round.turnParticipantId == nil || round.turnParticipantId == seat?.participantId
    }

    /// This player's lives, or the room's when they are shared.
    var livesLeft: Int? { takingTurns ? me?.livesLeft : round?.livesLeft }

    /// "Your turn" or "Sam's turn", while there is one.
    var turnLabel: String? {
        guard takingTurns, let round, round.isLive, let id = round.turnParticipantId else { return nil }
        if id == seat?.participantId { return "Your turn" }
        return displayName(ofParticipant: id).map { "\($0)\u{2019}s turn" }
    }

    func skipTurn() async {
        guard let instanceId = round?.instanceId else { return }
        await act { seat in try await API.skipTurn(seat: seat, instanceId: instanceId) }
    }

    // MARK: Typing

    /// Who is mid-guess right now, by LiveKit identity, and when to stop
    /// believing it.
    ///
    /// Peer to peer over LiveKit's data channel, never through the server.
    /// This is the one kind of state in the game that is worthless a second
    /// later: it does not belong in the event log, it must not bump the state
    /// version, and nothing about it should survive into the recording.
    private var typingUntil: [String: Date] = [:]
    private var typingSweep: Task<Void, Never>?
    private var lastTypingPing: Date?
    /// Whether THIS phone is mid-guess, for a game with no data channel. The
    /// poll reads it on its way out; there is no separate request.
    private var polledTyping = false
    /// Who the server last said was typing, by participant id. Only ever
    /// populated in a game with no video call.
    private var typingFromPoll: [Int] = []

    private static let typingTopic = "gtl-typing"
    /// Long enough to cover a thinking pause, short enough that a dropped
    /// "stopped" packet clears on its own rather than leaving a ghost.
    private static let typingTTL: TimeInterval = 5
    /// One packet every couple of seconds, not one per keystroke.
    private static let typingPing: TimeInterval = 2

    /// The names to put above the guess box, in a stable order.
    var typingNames: [String] {
        let now = Date()
        let live = typingUntil
            .filter { $0.value > now }
            .keys
            .sorted()
            .compactMap { knownName(forIdentity: $0) }
        // One or the other, never both: a video game has the data channel
        // and a video-less one has the poll.
        let polled = typingFromPoll.compactMap { id in
            state?.participants.first { $0.id == id }?.displayName
        }
        return live.isEmpty ? polled.filter { !$0.isEmpty } : live
    }

    /// Called as the guess field changes. Throttled, so holding down a key
    /// does not become a packet storm.
    func noteTyping(_ text: String) {
        guard round?.isLive == true else { return }
        if text.trimmed.isEmpty {
            polledTyping = false
            sendTyping(false)
            lastTypingPing = nil
            return
        }
        polledTyping = true
        let now = Date()
        if let last = lastTypingPing, now.timeIntervalSince(last) < Self.typingPing { return }
        lastTypingPing = now
        sendTyping(true)
    }

    /// Say the quiet part: they have stopped. Called on send and on dismiss,
    /// so the indicator goes the moment the guess does.
    func stoppedTyping() {
        lastTypingPing = nil
        polledTyping = false
        typingFromPoll = typingFromPoll.filter { $0 != seat?.participantId }
        sendTyping(false)
    }

    private func sendTyping(_ typing: Bool) {
        guard let room, let payload = try? JSONEncoder().encode(["typing": typing]) else { return }
        Task {
            // Lossy on purpose. A typing dot is not worth a retransmit, and
            // reliable delivery would queue these behind the state broadcasts
            // that actually matter.
            try? await room.localParticipant.publish(
                data: payload,
                options: DataPublishOptions(topic: Self.typingTopic, reliable: false),
            )
        }
    }

    private func handleTyping(_ data: Data, from identity: String?) {
        guard let identity,
              let body = try? JSONDecoder().decode([String: Bool].self, from: data) else { return }
        if body["typing"] == true {
            typingUntil[identity] = Date().addingTimeInterval(Self.typingTTL)
            startTypingSweep()
        } else {
            typingUntil[identity] = nil
        }
    }

    /// Expiry needs a clock of its own: nothing else redraws the screen when a
    /// packet simply stops arriving, so without this the last "typing" would
    /// sit there until the next guess.
    private func startTypingSweep() {
        guard typingSweep == nil else { return }
        typingSweep = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self else { return }
                let now = Date()
                self.typingUntil = self.typingUntil.filter { $0.value > now }
                if self.typingUntil.isEmpty {
                    self.typingSweep = nil
                    return
                }
            }
        }
    }

    func guess(_ raw: String) async {
        stoppedTyping()
        guard let instanceId = round?.instanceId, let seat else { return }
        error = nil
        do {
            let result = try await API.guess(seat: seat, instanceId: instanceId, raw: raw)
            guard self.seat?.code == seat.code else { return }
            lastGuess = result
            noteRejected(result, raw: raw)
            showGuessToast(result, raw: raw)
            // The chip is drawn from the board, and the board now rides back
            // on the answer. It used to take a second round trip to fetch —
            // most of a second, on a phone, of nothing happening after you
            // hit send, for a board the server had already built.
            //
            // Still a refresh when it is absent, because a phone can be
            // newer than the server it is talking to.
            if let next = result.state { await apply(next) } else { await refresh() }
        } catch {
            self.error = API.humanMessage(error)
        }
    }

    /// The last answer the list turned down, kept so the host can overrule it.
    ///
    /// Only for the host — nobody else has a decision to make — and only on
    /// an unordered round of an AUTHORED category. A ranked round has no slot
    /// to invent, and a football round has an authority: a miss on one is
    /// already queued for a Wikipedia lookup that puts the player on the
    /// board if they belong. Offering a vote next to that would let the host
    /// wave through a wrong answer to a question with a right one.
    ///
    /// Cleared the moment it is used or the round moves on, so the button can
    /// never be about a guess from two questions ago.
    private(set) var rejectedGuess: String?

    private func noteRejected(_ result: GuessResult, raw: String) {
        guard isHost, let board = round?.board, !board.ordered, !board.isFootball,
              result.verdict == "miss" else { return }
        rejectedGuess = raw
    }

    func allowRejectedGuess() async {
        guard let instanceId = round?.instanceId, let raw = rejectedGuess else { return }
        rejectedGuess = nil
        await act { seat in _ = try await API.allowGuess(seat: seat, instanceId: instanceId, raw: raw) }
    }

    func dismissRejectedGuess() { rejectedGuess = nil }

    private func showGuessToast(_ result: GuessResult, raw: String) {
        let text: String
        let emphatic: Bool

        switch result.verdict {
        case "hit":
            // The board just turned a row green. Nothing to add.
            return
        case "near":
            guard let rank = result.rank else { return }
            var placing = ordinal(rank)
            if let value = result.value,
               let stat = BoardStyle.placingStat(
                   value: value, unit: result.unit, metric: round?.board.metric
               ) {
                placing += ", \(stat)"
            }
            text = "\(result.name ?? "That one") · \(placing)"
            emphatic = true
        case "duplicate":
            text = "\(result.name ?? raw) · already up there"
            emphatic = false
        default:
            // Three different answers wearing one word. The database has
            // never heard of them; or it knows them and they do not qualify;
            // or it knows them because they were added AFTER this round was
            // frozen, in which case nothing can put them on this board.
            if result.unconfirmed == true {
                // Not "not on this list", which is a claim our records
                // cannot back.
                text = "Can't confirm \(result.known ?? raw) either way"
            } else if let known = result.known {
                text = "\(known) is not on this list"
            } else if result.checking == true {
                // Not "no such player" — the server has just gone to look
                // them up, and if they belong here they will land on the
                // board in a few seconds and score. Saying they do not exist
                // and then adding them is how this read as a bug.
                text = "Never heard of \u{201C}\(raw)\u{201D} — looking them up"
            } else if round?.board.isFootball == false {
                // An authored round has no database to have never heard of
                // them: the answers are a list somebody wrote, and a name that
                // is not on it is simply not on it.
                text = "\u{201C}\(raw)\u{201D} is not on this list"
            } else {
                text = "No player called \u{201C}\(raw)\u{201D}"
            }
            emphatic = false
        }

        guessToastCount += 1
        let shown = GuessToast(id: guessToastCount, text: text, emphatic: emphatic)
        guessToast = shown
        // Long enough to read a name and a number, short enough not to sit
        // over the board while the next guess is being shouted.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(3.5))
            guard let self, self.guessToast?.id == shown.id else { return }
            self.guessToast = nil
        }
    }

    // Posting bumps the room's version, so the message comes back through the
    // same /state refresh everything else does. Nothing is appended locally:
    // one path from the server's state to the screen, chat included.
    func sendChat(_ body: String) async {
        let text = body.trimmed
        guard !text.isEmpty else { return }
        await act { seat in _ = try await API.sendChat(seat: seat, body: text) }
    }

    // Irreversible, so the UI confirms first — see RoomView. The server is
    // the one that decides what was missed; this does not guess at it.
    func giveUp() async {
        guard let instanceId = round?.instanceId else { return }
        await act { seat in _ = try await API.giveUp(seat: seat, instanceId: instanceId) }
    }

    /// Look up the names this room did not recognise and add them, so the
    /// next game knows them. Explicitly asked for, never automatic: it
    /// fetches Wikipedia and writes new players into the database.
    func resolveReviews() async {
        await act { [weak self] seat in
            let result = try await API.resolveReviews(seat: seat)
            await MainActor.run { self?.reportReviews(result) }
        }
    }

    private func reportReviews(_ result: ReviewResolution) {
        let text: String
        if !result.added.isEmpty {
            text = "Added \(result.added.joined(separator: ", "))"
        } else if !result.failed.isEmpty {
            text = "Could not find \(result.failed.joined(separator: ", "))"
        } else if !result.alreadyKnown.isEmpty {
            text = "Already known: \(result.alreadyKnown.joined(separator: ", "))"
        } else {
            text = "No unknown names to look up"
        }
        guessToastCount += 1
        let shown = GuessToast(id: guessToastCount, text: text, emphatic: !result.added.isEmpty)
        guessToast = shown
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(4.5))
            guard let self, self.guessToast?.id == shown.id else { return }
            self.guessToast = nil
        }
    }

    func takeHint(rank: Int) async {
        guard let instanceId = round?.instanceId else { return }
        await act { seat in _ = try await API.hint(seat: seat, instanceId: instanceId, rank: rank) }
    }

    /// Give away the initials of an answer whose clue is already open.
    ///
    /// Like takeHint, nothing is shown from the reply: the reveal lands in the
    /// event log and comes back in the next state, so the host's sheet fills
    /// in by the same path as everybody else's.
    func takeInitials(rank: Int) async {
        guard let instanceId = round?.instanceId else { return }
        await act { seat in _ = try await API.initials(seat: seat, instanceId: instanceId, rank: rank) }
    }

    /// Host only. One more fact on a clue that is already up.
    func revealClueField(rank: Int, key: String) async {
        guard let instanceId = round?.instanceId else { return }
        await act { seat in
            _ = try await API.clueField(seat: seat, instanceId: instanceId, rank: rank, key: key)
        }
    }

    // Ending the game used to leave the host sitting in the room it had just
    // ended: the server marked it ended, /state still returned it, and the
    // screen did not change. Ending a game means leaving it.
    func endGame() async {
        await act { seat in try await API.endRoom(seat: seat) }
        guard error == nil else { return }
        await exit(announce: false)
    }

    private func act(_ body: @escaping (Seat) async throws -> Void) async {
        guard let seat else { return }
        error = nil
        do {
            try await body(seat)
            await refresh()
        } catch {
            guard self.seat?.code == seat.code else { return }
            self.error = API.humanMessage(error)
        }
    }
}

// MARK: - LiveKit

extension RoomStore: RoomDelegate {
    nonisolated func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        Task { @MainActor in refreshTiles() }
    }

    nonisolated func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        Task { @MainActor in refreshTiles() }
    }

    nonisolated func room(
        _ room: Room, participant: RemoteParticipant?, didReceiveData data: Data,
        forTopic topic: String, encryptionType: EncryptionType
    ) {
        let identity = participant?.identity?.stringValue
        switch topic {
        case "gtl-state":
            Task { @MainActor in handleBroadcast(data) }
        case "gtl-typing":
            Task { @MainActor in handleTyping(data, from: identity) }
        default:
            return
        }
    }

    // These signatures have to match the protocol exactly. They are optional
    // @objc methods, so a near-miss — TrackPublication where the protocol says
    // RemoteTrackPublication — compiles happily and then simply never fires.
    // That is how remote video came to never appear: the only thing refreshing
    // the tiles was a participant connecting, which happens before they have
    // published anything.
    nonisolated func room(
        _ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication
    ) {
        Task { @MainActor in refreshTiles() }
    }

    nonisolated func room(
        _ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication
    ) {
        Task { @MainActor in refreshTiles() }
    }

    nonisolated func room(
        _ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication
    ) {
        Task { @MainActor in refreshTiles() }
    }

    nonisolated func room(
        _ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication
    ) {
        Task { @MainActor in refreshTiles() }
    }

    // A track can be muted from outside this app, so the buttons follow the
    // room rather than only their own taps.
    nonisolated func room(
        _ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool
    ) {
        Task { @MainActor in refreshTiles() }
    }
}

// A seat outlives the process, so a crash or a backgrounded app that gets
// killed does not cost a guest their slot — and with it, their tile position
// in whatever gets recorded.
//
// Every seat this phone holds, and which one is on screen. Looking at another
// game puts one down without giving it up; only leaving does that.
enum SeatStore {
    private static let currentKey = "gtl.seat"
    private static let allKey = "gtl.seats"

    /// Hold this seat, and be the one on screen.
    static func save(_ seat: Seat) {
        write(seat, currentKey)
        write(all.filter { $0.code != seat.code } + [seat], allKey)
    }

    /// The seat on screen when the app was last open, if it was in a game.
    static func load() -> Seat? { read(Seat.self, currentKey) }

    /// The current one counts even where the list has never been written,
    /// which is every phone updating from a build that only knew one.
    static var all: [Seat] {
        let held = read([Seat].self, allKey) ?? []
        guard let current = load(), !held.contains(where: { $0.code == current.code }) else { return held }
        return held + [current]
    }

    /// Back to the lobby, still in the game.
    static func putDown() { UserDefaults.standard.removeObject(forKey: currentKey) }

    /// Out of the game.
    static func remove(code: String) {
        let rest = all.filter { $0.code != code }
        if load()?.code == code { putDown() }
        write(rest, allKey)
    }

    private static func write<T: Encodable>(_ value: T, _ key: String) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    private static func read<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }
}
