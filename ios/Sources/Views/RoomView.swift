import SwiftUI

// The podcast composition, live: board over the top two thirds, faces across
// the bottom third. Keeping the playing layout and the recorded layout the
// same means the shape of the video is being tested every time anyone plays,
// rather than discovered late when the compositor is written.
struct RoomView: View {
    @Environment(RoomStore.self) private var store

    @State private var guess = ""
    @State private var showingRoundPicker = false
    @State private var confirmingGiveUp = false
    @State private var showingActions = false
    @State private var showingHistory = false
    @State private var showingMenu = false
    /// Share was tapped in the actions menu; the sheet goes up once that menu
    /// is out of the way.
    @State private var shareWanted = false
    @State private var lookupWanted = false
    @State private var lookingUp = false
    @State private var sharing: ShareRequest?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    /// Whether the guess field holds the keyboard. The layout changes shape
    /// while you type rather than trying to fit everything at once.
    @FocusState private var typing: Bool


    var body: some View {
        // Every height here is a share of the space actually available, read
        // live from the geometry. It used to be a share of UIScreen's height,
        // which is a different number entirely once the keyboard is up: the
        // panel went on claiming a third of the WHOLE screen when only half
        // the screen was left, the board was squeezed into what remained, and
        // the pyramid drew straight over the controls and the status bar.
        // Pinned between the top safe area and the keyboard, so the whole
        // screen moves as one thing inside the keyboard's own animation
        // rather than each part arriving a frame late.
        KeyboardPinned {
            GeometryReader { geo in
                VStack(spacing: 0) {
                    header

                    BoardView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        // However tight it gets, the board stays inside its
                        // own slot rather than drawing over its neighbours.
                        .clipped()
                        // Over the board, not in the question band: the guess
                        // toast already owns that strip and the two can land
                        // in the same second. A discovery is also the one
                        // thing worth covering the board for.
                        .overlay(alignment: .center) { DiscoveryBanner() }
                        // The same slot, and the two never share it: the
                        // store refuses a sweep while a discovery is up,
                        // and no one guess can cause both — a correction
                        // places the single player it was handed.
                        .overlay(alignment: .center) { SweepBanner() }
                        // After the clip, so the button is not cut off by
                        // the board's own bounds.
                        .overlay(alignment: .topTrailing) { historyButton }
                        .overlay(alignment: .topLeading) { menuButton }
                        .zIndex(2)

                    // Under the board, not over it: the question is what the
                    // board is an answer to, and reading downwards from the
                    // pyramid to the words puts them in that order.
                    roundTitle
                        // The near miss lands ON the question, which is the
                        // line everyone is already looking at between
                        // guesses — and it covers the one thing it is safe to
                        // cover for three seconds.
                        .overlay { guessToast }
                        // Later siblings draw over earlier ones, so without
                        // this the faces would clip a toast taller than the
                        // band it sits in.
                        .zIndex(1)

                    RoundStatusLine()

                    if store.isHost { hostControls }

                    // A third of the screen, always — in a game that has
                    // faces in it. A room created without video has none, and
                    // reserving a third of the screen for an empty grid would
                    // be the app showing you the feature you turned off. The
                    // board takes the space instead; it is the only thing on
                    // screen that can use more of it.
                    //
                    // Nothing is hidden and nothing is squeezed when the
                    // keyboard appears — the whole stack keeps its shape and
                    // slides, which is what KeyboardPinned is for.
                    if store.videoEnabled {
                        bottomPanel
                            .frame(height: geo.size.height / 3)
                            .background(BoardStyle.background)
                            .clipped()
                    } else {
                        // The same question the faces answer, asked of a room
                        // that has none: who else is here. It takes only the
                        // height its own cards need rather than a third of
                        // the screen, and the board — which is still the only
                        // thing that can use more space — keeps the rest.
                        PlayersView()
                    }

                    // Everything below the faces is one panel: the guesses,
                    // the host's override, and the controls. Grouped because
                    // the typing tab rises from behind the whole of it — the
                    // panel's own background is what hides the tab until it
                    // has cleared the top edge, so it slides out rather than
                    // fading in on top. No clipping, and nothing to keep in
                    // sync with the tab's height.
                    VStack(spacing: 0) {
                        // Under the faces, because that is the order of the
                        // recording: board, then who is playing, then what
                        // they said. It costs the board 50pt and earns the
                        // only record of the wrong answers anybody will see.
                        GuessFeedView()

                        // The host's final say, when the list has just turned
                        // something down. Above the footer rather than in the
                        // toast, because the toast goes away on its own and
                        // this is a decision somebody has to make.
                        hostOverrideBar

                        // One row: your own controls, the field, and the
                        // menu. It sits on the very bottom edge, and
                        // therefore directly on top of the keyboard.
                        footer
                    }
                    .background(BoardStyle.background)
                }
                .frame(width: geo.size.width, height: geo.size.height)
                // Swipe down ANYWHERE to put the keyboard away, not just on
                // the field. With the keyboard up the field is a thin strip at
                // the bottom of the screen and the board is the part you are
                // looking at, so that is where the hand already is.
                //
                // On the container rather than inside it, so a child with a
                // gesture of its own still wins: the guess feed scrolls
                // sideways, a tile's long press still opens its menu, and a
                // found row still takes a tap. The 12pt threshold and the
                // vertical-dominance check in the modifier do the rest.
                .swipeDownToDismissKeyboard()
            }
            .background(BoardStyle.background)
        }
        // Without this SwiftUI's own avoidance shifts the container too, and
        // everything moves twice.
        .ignoresSafeArea(.keyboard)
        .background(BoardStyle.background)
        // The call carries on off screen — the audio background mode is what
        // allows that — but the camera cannot, so it is put away and found
        // again rather than left publishing frames iOS has stopped supplying.
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background: Task { await store.enterBackground() }
            case .active: Task { await store.enterForeground() }
            default: break
            }
        }
        // The grab handle on every sheet, for the same reason the X is on
        // every sheet: these two were the only ones you could not see were
        // draggable until you tried.
        .sheet(isPresented: $showingRoundPicker) {
            RoundPickerView().presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showingHistory) {
            HistorySheet().presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showingMenu) {
            MenuSheet().presentationDragIndicator(.visible)
        }
        // Giving up cannot be undone and ends the round for everybody, which
        // is the one case that earns a confirmation. Choosing a round does
        // not, which is why they are not the same button by accident.
        .confirmationDialog(
            "Give up and show the answers?",
            isPresented: $confirmingGiveUp,
            titleVisibility: .visible
        ) {
            Button("Show the answers", role: .destructive) { Task { await store.giveUp() } }
            Button("Keep playing", role: .cancel) { }
        }
    }


    // A near miss shouts; everything else murmurs. Being close is news, and
    // amber against a green-and-violet board with dark text on a filled
    // capsule is readable across a room on a video call. Being wrong is just
    // an answer, and a quiet slate pill says it without stopping the game.
    @ViewBuilder
    private var guessToast: some View {
        if let toast = store.guessToast {
            Text(toast.text)
                .font(.body(toast.emphatic ? 16 : 14, weight: toast.emphatic ? .bold : .semibold))
                .foregroundStyle(
                    toast.emphatic
                        ? Color(red: 0.11, green: 0.09, blue: 0.02)
                        : Color.white.opacity(0.92)
                )
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.horizontal, toast.emphatic ? 20 : 16)
                .padding(.vertical, toast.emphatic ? 14 : 11)
                .background(
                    Capsule()
                        .fill(
                            toast.emphatic
                                ? Color(red: 0.98, green: 0.75, blue: 0.14)
                                : Color(red: 0.20, green: 0.22, blue: 0.26)
                        )
                        .shadow(color: .black.opacity(toast.emphatic ? 0.55 : 0.4),
                                radius: toast.emphatic ? 16 : 10, y: 5)
                )
                .padding(.horizontal, 16)
                .transition(
                    reduceMotion
                        ? .opacity
                        : .scale(scale: 0.88).combined(with: .opacity)
                )
                .animation(
                    reduceMotion ? .easeOut(duration: 0.2)
                                 : .spring(response: 0.32, dampingFraction: 0.78),
                    value: store.guessToast
                )
        }
    }

    /// "Count it anyway" — the host overruling the list on a borderline answer.
    ///
    /// Some rounds are judgement, not fact: there is no authority on the
    /// excuses for being late to work, so the list is a dozen good ones and
    /// the host decides the rest. Without this the only way to agree with a
    /// player is to argue with a database in front of a camera.
    @ViewBuilder
    private var hostOverrideBar: some View {
        if let rejected = store.rejectedGuess, store.round?.isLive == true {
            HStack(spacing: 10) {
                Text("“\(rejected)”")
                    .font(.body(14, weight: .semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)

                Spacer(minLength: 0)

                Button("Count it") {
                    Task { await store.allowRejectedGuess() }
                }
                .font(.body(14, weight: .bold))
                .foregroundStyle(.black)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Capsule().fill(Color(red: 0.29, green: 0.84, blue: 0.50)))

                Button {
                    store.dismissRejectedGuess()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(.white.opacity(0.6))
                        .frame(width: 28, height: 28)
                }
                .accessibilityLabel("Leave it off the board")
            }
            .padding(.leading, 16)
            .padding(.trailing, 6)
            .padding(.vertical, 6)
            .background(Color.white.opacity(0.08))
            .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            .animation(
                reduceMotion ? .easeOut(duration: 0.2)
                             : .spring(response: 0.3, dampingFraction: 0.9),
                value: store.rejectedGuess,
            )
        }
    }

    // The question the board is answering.
    @ViewBuilder
    private var roundTitle: some View {
        if let round = store.round {
            // Just the question. The found count was telling you what the
            // board already shows.
            Text(round.board.title)
                .font(.display(15))
                .multilineTextAlignment(.center)
                .foregroundStyle(.white)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                // No band behind it. The question sat on a lighter surface to
                // separate it from the board and the faces, and all that
                // actually separated was the colour: a grey stripe across the
                // middle of the screen. The spacing says the same thing more
                // quietly, and the board gets the whole background back.
                .background(BoardStyle.background)
        }
    }

    // Faces and chat share the bottom third rather than splitting it: chat is
    // there for the player whose camera or microphone has failed, which is
    // precisely when their tile is worth nothing anyway.
    // Faces only, for now. The Video/Chat tabs are off while the call is the
    // thing being tested — chat was built for the player whose camera or
    // microphone has failed, and a tab bar costs the faces vertical space in
    // every game where nothing has failed. ChatView and its endpoint are
    // untouched, so this is one view away from coming back.
    private var bottomPanel: some View {
        VideoGridView(tiles: store.tiles)
    }



    // Just the code. Sharing sits with the other actions, and the state
    // version was a debugging aid that earned its place during Phase 2 and
    // stopped earning it once the sync stopped being the thing under test.
    // No code on screen. People join by tapping the link you send them, so a
    // six-character string to read out and mistype is a step that no longer
    // needs to exist.
    // Nothing but the occasional video note now that the code has gone, so it
    // takes no space at all unless it has something to say. An empty bar
    // across the top was costing the board a row of its own height.
    @ViewBuilder
    private var header: some View {
        if let note = store.videoNote {
            Text(note)
                .font(.body(11))
                .foregroundStyle(.orange)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
        }
    }

    // History, floating in the board's top-right corner.
    //
    // It is not in a bar, because a bar costs the board its height whether
    // anybody is looking at this button or not — and the board is the only
    // thing on screen that can use more space. It is safe to float here: the
    // top row of the pyramid is 56% of the width and centred, so the corner
    // it sits in is 22% of the screen that the board was never going to use.
    //
    // The same component as everything in the footer, at the same 44pt. The
    // one control above the board should not also be the only one you have
    // to aim at.
    private var historyButton: some View {
        Button { showingHistory = true } label: {
            GlassCircle {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.system(size: GlassStyle.symbol, weight: .semibold))
                    .foregroundStyle(.white)
            }
        }
        .accessibilityLabel("Round history")
        .padding(.trailing, 10)
        .padding(.top, 6)
    }

    // The mirror of the history button, in the corner the pyramid leaves empty
    // on the other side. Things about YOU live behind this one — your games,
    // your notifications — and things about this game stay behind the ellipsis.
    private var menuButton: some View {
        Button { showingMenu = true } label: {
            GlassCircle {
                Image(systemName: "line.3.horizontal")
                    .font(.system(size: GlassStyle.symbol, weight: .semibold))
                    .foregroundStyle(.white)
            }
        }
        .accessibilityLabel("Menu")
        .padding(.leading, 10)
        .padding(.top, 6)
    }

    // Only what you need BEFORE a round: pick one, start it. It goes away
    // once the round is live, because by then there is nothing left to set up
    // — everything you can still do lives in the one row at the bottom.
    @ViewBuilder
    private var hostControls: some View {
        if store.round?.isLive != true {
            HStack {
                Button("Choose round") { showingRoundPicker = true }
                    .buttonStyle(.bordered)
                Button("Start") { Task { await store.startRound() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(store.pendingInstanceId == nil)
                Spacer()
            }
            .padding(.horizontal)
            .padding(.bottom, 8)
        }
    }

    // One row for every action available at any moment of a game: your own
    // microphone and camera on the left, what you can do to the room on the
    // right, and the way out last.
    //
    // All one height, all the same material, so the row reads as one set of
    // controls. Colour is kept for meaning rather than decoration: red means
    // either "this is off" or "this ends something", and everything else is
    // plain white. The row previously carried red, red, blue, red and blue at
    // once, which gave the eye no hierarchy to use.
    private var footer: some View {
        VStack(spacing: 6) {
            // The error gets its own line rather than competing for width
            // with six controls, where it was truncated to a few characters
            // exactly when it had something to say.
            // Errors only. A verdict used to live here too, which meant a
            // line of text saying "hit" sat above a board that had just
            // turned a row green — the same news, twice, in the worse place.
            if let error = store.error {
                Text(error)
                    .font(.body(11))
                    .foregroundStyle(.red)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            HStack(spacing: 8) {
                // Only where there is a call to be heard on. Leaving them in
                // a video-off game would be two buttons that cannot work, and
                // the honest answer to "why is my mic dead" is that this game
                // never had one.
                if store.videoEnabled {
                Button {
                    Task { await store.setMicrophone(!store.microphoneOn) }
                } label: {
                    // The tap has to land on the button straight away. What
                    // follows it — a reconnect, a prompt, a publish — takes
                    // long enough that an unchanged icon reads as a button
                    // that did nothing, which is what made these two feel
                    // sticky and invited the second and third tap.
                    if store.microphoneBusy {
                        ProgressView()
                            .controlSize(.small)
                            .tint(.white)
                    } else {
                        Image(systemName: store.microphoneOn ? "mic.fill" : "mic.slash.fill")
                            .font(.system(size: GlassStyle.symbol))
                            .foregroundStyle(store.microphoneOn ? .white : .red)
                    }
                }
                .buttonStyle(GlassCircleButtonStyle())
                .disabled(store.microphoneBusy)
                .accessibilityLabel(store.microphoneOn ? "Mute" : "Unmute")

                Button {
                    Task { await store.setCamera(!store.cameraOn) }
                } label: {
                    if store.cameraBusy {
                        ProgressView()
                            .controlSize(.small)
                            .tint(.white)
                    } else {
                        Image(systemName: store.cameraOn ? "video.fill" : "video.slash.fill")
                            .font(.system(size: GlassStyle.symbol))
                            .foregroundStyle(store.cameraOn ? .white : .red)
                    }
                }
                .buttonStyle(GlassCircleButtonStyle())
                .disabled(store.cameraBusy)
                .accessibilityLabel(store.cameraOn ? "Turn camera off" : "Turn camera on")
                }

                // The field takes the space the controls do not, instead of
                // sitting on a row of its own under an empty one.
                guessField

                // Everything else is behind one button. Mute and camera are
                // the two you reach for mid-sentence and they stay out here;
                // the rest are things you do once a game.
                Button { showingActions = true } label: {
                    GlassCircle {
                        Image(systemName: "ellipsis")
                            .font(.system(size: GlassStyle.symbol, weight: .semibold))
                            .foregroundStyle(.white)
                    }
                }
                .accessibilityLabel("More options")
                .popover(isPresented: $showingActions, arrowEdge: .bottom) {
                    RoomActionsMenu(
                        onGiveUp: { confirmingGiveUp = true },
                        onShare: { shareWanted = true },
                        onLookUp: { lookupWanted = true },
                        onDismiss: { showingActions = false }
                    )
                    .presentationCompactAdaptation(.popover)
                }
                // Not a delay: the popover closing is the signal. One
                // presentation at a time is the whole point — two at once is
                // what left the ellipsis button dead.
                .onChange(of: showingActions) { _, open in
                    guard !open else { return }
                    if shareWanted {
                        shareWanted = false
                        if let link = store.inviteLink { sharing = ShareRequest(url: link) }
                    }
                    // Same one-presentation-at-a-time rule as the share
                    // sheet: opened on the popover's close, not on the tap.
                    if lookupWanted {
                        lookupWanted = false
                        lookingUp = true
                    }
                }
                .sheet(item: $sharing) { request in
                    ActivitySheet(items: [request.url])
                }
                .sheet(isPresented: $lookingUp) {
                    PlayerLookupSheet()
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 6)
        // Just clear of the home indicator, which the content now runs
        // underneath — the indicator is a thin bar at the very bottom, not
        // the 34pt the safe area reserves for it.
        .padding(.bottom, typing ? 8 : 12)
    }


    // Everyone types. You can still shout, and mostly will, but a player whose
    // microphone has failed can now play rather than watch.
    //
    // It sits IN the control row, taking the width the buttons do not, rather
    // than on a row of its own beneath an almost-empty one.
    private var guessField: some View {
        let live = store.canGuess
        let canSend = live && !guess.trimmed.isEmpty

        return GlassField {
            HStack(spacing: 4) {
                TextField(guessPrompt, text: $guess)
                    .onChange(of: guess) { _, text in store.noteTyping(text) }
                    .onChange(of: typing) { _, focused in
                        // Putting the keyboard away is leaving the guess, even
                        // with half a word still in the box.
                        if !focused { store.stoppedTyping() }
                    }
                    .textFieldStyle(.plain)
                    .font(.body(15))
                    .autocorrectionDisabled()
                    // The keyboard's blue key says Send and sends. Leaving it
                    // as Return meant the most obvious button did nothing.
                    .submitLabel(.send)
                    .focused($typing)
                    .onSubmit(submit)
                    .disabled(!live)
                    .padding(.leading, 14)

                Button(action: submit) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(canSend ? Color.black : Color.white.opacity(0.35))
                        .frame(width: 28, height: 28)
                        .background(
                            Circle().fill(canSend ? Color.white : Color.white.opacity(0.12))
                        )
                }
                .disabled(!canSend)
                .padding(.trailing, 5)
                .animation(.spring(response: 0.25, dampingFraction: 1.0), value: canSend)
            }
            .frame(height: GlassStyle.controlHeight)
        }
    }

    /// Says why the box is not taking a guess, on the box itself.
    private var guessPrompt: String {
        guard store.round?.isLive == true, !store.canGuess else { return "Your guess\u{2026}" }
        if store.livesLeft == 0 { return "Out of lives" }
        return store.turnLabel ?? "Your guess\u{2026}"
    }

    private func submit() {
        let raw = guess.trimmed
        guard !raw.isEmpty else {
            // An empty send is how you ask for the keyboard to go away.
            typing = false
            return
        }
        guess = ""
        Task {
            await store.guess(raw)
            // Causality: fired on the verdict, which is the event, rather than
            // on the tap, which is only the request. Hits and misses feel
            // different because they are different.
            switch store.lastGuess?.verdict {
            case "hit": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "miss": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            default: break
            }
        }
    }
}

/// 1st, 2nd, 3rd, 11th. Free rather than private to a view because the toast
/// and the near-miss tooltip have to say a placing the same way.
func ordinal(_ n: Int) -> String {
    let suffix: String
    switch (n % 100, n % 10) {
    case (11, _), (12, _), (13, _): suffix = "th"
    case (_, 1): suffix = "st"
    case (_, 2): suffix = "nd"
    case (_, 3): suffix = "rd"
    default: suffix = "th"
    }
    return "\(n)\(suffix)"
}

func verdictColour(_ verdict: String) -> Color {
    switch verdict {
    case "hit": return .green
    case "near": return .orange
    case "duplicate": return .blue
    default: return .red
    }
}


