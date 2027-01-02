import SwiftUI

// A port of PyramidRow from client/src/pages/TenablePage.tsx, kept
// deliberately faithful: the same widths, the same two gradients, the same
// value badge. Three clients drawing the same board differently would be
// three chances for the recorded video to look like none of them.
//
// The geometry is the show's: narrowest at rank 1, widening to full width at
// rank 10 as the board descends.
enum BoardStyle {
    static let green = (
        top: Color(red: 0.290, green: 0.871, blue: 0.502),     // tailwind green-400
        bottom: Color(red: 0.086, green: 0.639, blue: 0.290)   // green-600
    )
    static let violet = (
        top: Color(red: 0.545, green: 0.361, blue: 0.965),     // violet-500
        bottom: Color(red: 0.427, green: 0.157, blue: 0.851)   // violet-700
    )
    // Revealed by giving up. Deliberately colourless next to the green: the
    // board should read at a glance as what you got and what you didn't, and
    // a second bright colour would make a missed answer look like a prize.
    static let missed = (
        top: Color(red: 0.282, green: 0.333, blue: 0.408),     // slate-600
        bottom: Color(red: 0.200, green: 0.255, blue: 0.333)   // slate-700
    )

    /// The app's base. Never #000000 — a true black makes every edge in a
    /// dark UI read as a cut rather than a surface.
    static let background = Color(red: 0.039, green: 0.047, blue: 0.063)

    /// The band the question sits in: one step up from the base, which is
    /// enough to separate it without becoming a third colour in the room.
    static let titleBand = Color(red: 0.098, green: 0.110, blue: 0.137)

    /// A fee as people say it: 37.5m, 25m, 900k. No currency symbol, because
    /// the board only carries the amount — the written fee, with its symbol,
    /// is in the clue.
    static func money(_ value: Double) -> String {
        if value >= 1_000_000 {
            let m = value / 1_000_000
            return m == m.rounded() ? "\(safeInt(m))m" : String(format: "%.1fm", m)
        }
        if value >= 1_000 {
            let k = value / 1_000
            return k == k.rounded() ? "\(safeInt(k))k" : String(format: "%.1fk", k)
        }
        return String(safeInt(value))
    }

    /// What a value badge reads, or nothing at all.
    ///
    /// Lives here, on the board's own style, because the board is not the
    /// only screen that shows one and the review had its own copy of this
    /// that had quietly drifted: it dropped the number whenever the round
    /// carried no unit, which is every football round, so a whole game's
    /// worth of appearances and goals never appeared. One answer must not
    /// read two ways in one app, and the only way to mean that is one
    /// function.
    static func badgeText(value: Double, unit: String?, display: String?) -> String? {
        // A shirt number is not a score. On a squad round the board is not
        // ranked by it — it is not ranked by anything — so putting "8 shirt"
        // next to a name states a fact nobody asked for and makes the row
        // look like it placed eighth.
        if unit == "shirt" { return nil }
        // A transfer fee is a price, not a count. "37500000 fee" is unreadable
        // at a glance and wraps the badge onto two lines; "37.5m" is the
        // number people actually say.
        if unit == "fee" { return money(value) }
        // An authored round already knows how its number should read, and the
        // raw one would not fit the badge: 17098246 km² is not a thing anybody
        // can take in at a glance.
        if let display, !display.isEmpty { return display }
        let number = String(safeInt(value))
        guard let unit, !unit.isEmpty else {
            // No unit and no number is an unordered round — "name any ten of
            // these" is not ranked by anything, and a zero next to a correct
            // answer reads as having scored nothing.
            return value == 0 ? nil : number
        }
        return "\(number) \(unit)"
    }

    /// The number beside a near miss's placing, for the feed's chip and the
    /// guesser's toast alike. They were two copies, and the rule that a zero
    /// with no unit means "this round has no number" reached only the chip,
    /// so the toast still read "12th, 0 goals" on a Ballon d'Or ranking.
    static func placingStat(value: Double, unit: String?, metric: String?) -> String? {
        if unit == "shirt" { return nil }
        if unit == "fee" { return money(value) }
        if unit?.isEmpty != false && value == 0 { return nil }
        // `unit` is only set for the odd metrics. On an ordinary round the
        // metric IS the unit — and "none" is the marker an authored round
        // carries, not a word to print.
        let word = unit?.isEmpty == false ? unit! : (metric == "none" ? "" : (metric ?? ""))
        let number = String(safeInt(value))
        return word.isEmpty ? number : "\(number) \(word)"
    }

    /// 56% at rank 1, widening by 4.9 points a row — the web game's formula.
    static func widthFraction(rank: Int) -> CGFloat {
        min(1.0, (56 + CGFloat(rank - 1) * 4.9) / 100)
    }
}

struct BoardView: View {
    @Environment(RoomStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Which row's clue is on screen. A clue is now a sheet rather than text
    /// crammed into a capsule, so it can be read, dismissed, and opened again
    /// later — the inline version was gone the moment the row was reused, and
    /// unreadable before that.
    /// There is ONE sheet here, carrying whichever of the two things a row
    /// can open. Two `.sheet` modifiers on one view is how the share invite
    /// broke: a view can only be presenting one thing, and the second
    /// modifier wedges the first.
    @State private var showingClue: BoardSheet?
    /// Drives the wave. Counts up forever; each row works out its own moment
    /// from it, so there is one timer for the board rather than ten.
    @State private var wave: Int = 0
    /// When each clue this screen has already accounted for was taken. A clue taken
    /// anywhere in the room opens here too, but only once, and never for the
    /// ones that were already on the board when this screen appeared —
    /// joining a round mid-way should not fire four sheets at you.
    @State private var announced: Set<Int> = []

    var body: some View {
        if let round = store.round {
            pyramid(round)
                // 32, not 10: the pyramid is 44pt narrower than the screen it
                // sits on. Every row is a fraction of what is left, so the
                // widest loses the full 44 and the narrowest about 25, which
                // keeps the shape of the pyramid while giving the board an
                // edge to sit inside rather than running to the bezel.
                .padding(.horizontal, 32)
                .padding(.vertical, 6)
                // One timer, not ten. Off entirely under reduced motion: a
                // repeating sweep across the whole screen is exactly the kind
                // of ambient movement that setting exists to stop.
                .task(id: reduceMotion) {
                    guard !reduceMotion else { return }
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(10))
                        guard !Task.isCancelled else { return }
                        wave += 1
                    }
                }
                // The host spends the clue and their own screen opens it,
                // because they asked for it and the round is waiting on them
                // to read it out.
                //
                // Nobody else's does. A sheet that throws itself over the
                // board takes the screen away from whatever its owner was
                // doing — reading the board, halfway through typing a guess —
                // to show them something they did not ask for and can see
                // anyway: the slot's clue button lights up the moment the clue
                // lands, and a push says who gave it away. Those two are the
                // whole of what a guest needs, and they cost nothing to
                // ignore.
                //
                // The bookkeeping still runs for everyone, so a guest who
                // opens a clue later is not told it is new.
                //
                // Counted by WHEN the clue was taken, not which row it is on.
                // A row is not a clue's identity on an unordered board: the
                // answers fill from the top and the clues are re-seated above
                // them, so naming a player moves every clue left on the board
                // down a row. Watching ranks, that reads as a clue nobody
                // took, and the host's screen threw a sheet over the board on
                // somebody else's correct guess.
                .onAppear { announced = Set(round.board.hints.map(\.tMs)) }
                .onChange(of: round.board.hints.map(\.tMs)) { _, taken in
                    let fresh = taken.filter { !announced.contains($0) }
                    announced.formUnion(taken)
                    if store.isHost, let newest = fresh.max(),
                       let hint = round.board.hints.first(where: { $0.tMs == newest }) {
                        showingClue = .clue(rank: hint.rank)
                    }
                }
                .sheet(item: $showingClue) { sheet in
                    switch sheet {
                    case .clue(let rank):
                        ClueSheet(
                            rank: rank,
                            hint: round.board.hints.first { $0.rank == rank },
                            impliedClues: round.board.impliedClues,
                            canReveal: store.isHost && round.isLive
                        )
                        .presentationDetents([.height(340)])
                        .presentationDragIndicator(.visible)
                    case .player(let id, let name):
                        PlayerCardSheet(footballerId: id, name: name)
                            .presentationDragIndicator(.visible)
                    }
                }
        } else {
            VStack(spacing: 6) {
                let ready = store.isHost && store.pendingInstanceId != nil
                Text(ready ? "Your round is ready" : "No round yet")
                    .font(.body(15)).foregroundStyle(.secondary)
                if store.isHost {
                    Text(ready ? "Press Start when everyone\u{2019}s here." : "Choose a round, then Start.")
                        .font(.body(12)).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    // Each row gets an EXPLICIT height worked out from the space available,
    // rather than an equal share of it.
    //
    // A share is what it used to take, and a share has a floor: the capsule's
    // text will not render below its own intrinsic height, so once the board
    // was squeezed under roughly 245pt the rows stopped shrinking and started
    // overlapping instead — ranks 2 to 9 bunched into a band with 10 stranded
    // below it, which is exactly what the keyboard animation did on its way
    // past.
    private func pyramid(_ round: RoomRound) -> some View {
        GeometryReader { geo in
            let rows = max(round.board.target, 1)
            let spacing: CGFloat = 5
            let rowHeight = max(8, (geo.size.height - spacing * CGFloat(rows - 1)) / CGFloat(rows))
            VStack(spacing: spacing) {
                ForEach(1...rows, id: \.self) { rank in
                    row(rank: rank, round: round, width: geo.size.width, height: rowHeight)
                }
            }
            .frame(height: geo.size.height, alignment: .top)
        }
    }

    /// What sits in a given SLOT, which is not the same as a given rank.
    ///
    /// An ordered board is a ranking: rank 3 belongs in slot 3 and nowhere
    /// else. An unordered one — "name any ten of this squad" — has no
    /// ranking at all, so the names fill from the top as they are found, and
    /// the slots are just rows.
    ///
    /// The server hands them over already in that order, which is the only
    /// place it can be decided: sorting by rank here made a later answer
    /// appear ABOVE an earlier one, because an unordered round's ranks are
    /// positions in a pool longer than the board.
    private func answer(slot: Int, round: RoomRound) -> RevealedAnswer? {
        if round.board.ordered {
            return round.board.revealed.first { $0.rank == slot }
        }
        let inOrder = round.board.revealed
        return slot <= inOrder.count ? inOrder[slot - 1] : nil
    }

    private func row(rank: Int, round: RoomRound, width: CGFloat, height: CGFloat) -> some View {
        PyramidRow(
            rank: rank,
            // A number on an unordered board claims a ranking that is not
            // there, and this one was asking people to name the squad in
            // order of shirt number.
            showsRank: round.board.ordered,
            answer: answer(slot: rank, round: round),
            // A clue whose player has been named is not a clue this row has
            // any more -- it points at somebody already on the board.
            hasClue: round.board.hints.contains { $0.rank == rank && $0.spent != true },
            // Only football rounds have anything behind a blank slot. An
            // authored round's answers are a list somebody typed, with no
            // career to hint at, so offering a clue there opens an empty card.
            canHint: store.isHost && round.isLive && round.board.isFootball,
            // Bottom to top: rank 10 goes first, rank 1 last. The board reads
            // downwards, so a wave running the other way is movement rather
            // than a second way of reading it.
            waveTick: wave,
            waveDelay: Double(max(round.board.target, 1) - rank) * 0.11,
            onClue: { clue(rank: rank, round: round) },
            onTap: { tap(slot: rank, round: round) }
        )
        .frame(width: width * BoardStyle.widthFraction(rank: rank), height: height)
        .frame(maxWidth: .infinity)
        // A row changing colour is the single most important event on this
        // screen, so it is a spring rather than a cut. Critically damped:
        // nothing was thrown, so nothing should bounce.
        .animation(
            reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.38, dampingFraction: 1.0),
            value: round.board.revealed.count
        )
    }

    /// Tapping a row that has a name on it opens that player's career.
    /// Anyone can, at any time, including after the round has ended and
    /// including on an answer that was revealed by giving up — the point of
    /// the card is to settle the "who even is that" the board starts.
    /// Opens for ANY row with a name on it, including one the board cannot
    /// identify. A row that looks tappable and does nothing is indisputably
    /// worse than one that opens and says it knows nothing — and silence is
    /// also undebuggable, because a missing id and a dead gesture look exactly
    /// alike from the far side of the screen.
    private func tap(slot: Int, round: RoomRound) {
        guard let answer = answer(slot: slot, round: round) else { return }
        showingClue = .player(id: answer.footballerId, name: answer.name)
    }

    /// The host takes a clue and their own screen opens it. Anyone may
    /// reopen one already taken, after the round has ended too — it is in the
    /// event log either way.
    private func clue(rank: Int, round: RoomRound) {
        let existing = round.board.hints.contains { $0.rank == rank }
        // Whether this ROW is occupied, asked the same way the row was
        // filled. An unordered board fills positionally — the Nth name found
        // goes in slot N — while a revealed answer's `rank` is its place in
        // the frozen pool and has nothing to do with the slot it landed in.
        // Matching on rank therefore read a blank slot as taken whenever some
        // player already up there happened to carry that number, and the
        // long press did nothing. It still buzzed, because the haptic had
        // fired before this was consulted, so it looked like a dead button
        // rather than a refusal.
        let taken = answer(slot: rank, round: round) != nil
        if existing {
            // Reopening one already taken — nobody else needs to see that.
            showingClue = .clue(rank: rank)
        } else if store.isHost, round.isLive, !taken {
            // A clue arriving is a commit, so it earns a heavier haptic —
            // fired here, on the one path that actually takes one.
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            // Not opened here. The clue lands in the event log, comes back in
            // the next state, and opens on every screen including this one —
            // one path, so the host sees exactly what the room sees.
            Task { await store.takeHint(rank: rank) }
        }
    }
}

/// What the board's one sheet is currently showing. A rank identifies a clue
/// and a footballer id identifies a card, and the two id spaces overlap, so
/// the case name is part of the identity — otherwise clue 7 and footballer 7
/// would be the same sheet.
private enum BoardSheet: Identifiable {
    case clue(rank: Int)
    /// The id is optional: a row can carry a name the board cannot put a
    /// footballer to. The name is the identity here, because that is the only
    /// thing such a row has.
    case player(id: Int?, name: String)

    var id: String {
        switch self {
        case .clue(let rank): "clue-\(rank)"
        case .player(_, let name): "player-\(name)"
        }
    }
}

// A clue, laid out as the few facts it actually is. The capsule version ran
// them together on one line inside a shape that had no room for them, at a
// size that shrank with the board.
private struct ClueSheet: View {
    let rank: Int
    let hint: TakenHint?
    let impliedClues: [String]
    /// Whether the person reading this can spend the initials on it: the host,
    /// in a round that is still being played.
    let canReveal: Bool

    @Environment(RoomStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    // Transfer fields first: on a transfer round they are the answer's whole
    // context, and the career fields below are mostly absent.
    private static let fields: [(String, String)] = [
        ("fee", "Fee"), ("fromClub", "From"), ("toClub", "To"),
        ("nationality", "Nationality"), ("position", "Position"), ("years", "Years"),
        ("club", "Club"), ("squadNumber", "Shirt"), ("age", "Age"),
        // Never both: the server sends one or the other, so a player who has
        // died gets a row that says so instead of an age he never reached.
        ("ageAtDeath", "Age at death"),
    ]

    /// The facts the room has been given, in the order the server gives them.
    private var rows: [(String, String)] {
        Self.fields.compactMap { key, label in
            // A clue that restates the question is not a clue: if the round is
            // "Italian forwards", nationality and position are already known.
            guard !impliedClues.contains(key), let value = hint?.clue?[key]?.display else { return nil }
            return (label, value)
        }
    }

    /// The facts this answer still has, which the host can hand over one at a
    /// time. The server decides what is on offer; this only has to put the
    /// labels on them, in the order it was sent.
    private var pending: [(String, String)] {
        (hint?.hidden ?? []).compactMap { key in
            guard let label = Self.fields.first(where: { $0.0 == key })?.1 else { return nil }
            return (key, label)
        }
    }

    /// A fact that has not been given away yet: a button for the host, and
    /// for everybody else the fact that there IS one.
    ///
    /// Said rather than left out, for the same reason the initials row is:
    /// the room should be able to see what is left to ask the host for. A
    /// clue they cannot tell is there is a clue nobody will think to want.
    private func pendingRow(key: String, label: String) -> some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            if canReveal {
                Button("Reveal") {
                    Task { await store.revealClueField(rank: rank, key: key) }
                }
                .font(.body(13, weight: .semibold))
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
            } else {
                Text("Hidden").font(.body(15)).foregroundStyle(.tertiary)
            }
        }
    }

    // The one clue the host decides on at the time. Everything above it was
    // settled when the round was frozen; this is spent, so it is a button
    // until somebody presses it and a fact afterwards.
    @ViewBuilder private var initialsRow: some View {
        HStack {
            Text("Initials").foregroundStyle(.secondary)
            Spacer()
            if let initials = hint?.initials {
                Text(initials)
                    .font(.body(15, weight: .semibold))
                    .monospaced()
            } else if canReveal {
                Button("Reveal") {
                    Task { await store.takeInitials(rank: rank) }
                }
                .font(.body(13, weight: .semibold))
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
            } else {
                // Said rather than left out, so the room knows there is one
                // more thing to ask the host for.
                Text("Hidden").font(.body(15)).foregroundStyle(.tertiary)
            }
        }
    }

    var body: some View {
        NavigationStack {
            // One list rather than two branches, because the initials row
            // belongs on a clue with nothing else in it most of all: a round
            // that has already told you the nationality and the position has
            // nothing left to give except the name.
            List {
                ForEach(rows, id: \.0) { label, value in
                    HStack {
                        Text(label).foregroundStyle(.secondary)
                        Spacer()
                        Text(value).font(.body(15, weight: .semibold))
                    }
                }
                // What is given sits above what is not, so the sheet reads
                // as a clue that is filling in rather than a form with gaps.
                ForEach(pending, id: \.0) { key, label in
                    pendingRow(key: key, label: label)
                }
                initialsRow
                if rows.isEmpty && pending.isEmpty {
                    Text("Everything else known about this one is already in the question.")
                        .font(.body(12))
                        .foregroundStyle(.secondary)
                }
            }
            .listStyle(.plain)
            .navigationTitle("Clue for \(rank)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    // An X, not "Done": there is nothing to be done here.
                    // The sheet shows a clue and the only thing you can do
                    // with it is close it, which is what an X means. Every
                    // other sheet in the app now closes the same way.
                    SheetCloseButton { dismiss() }
                }
            }
        }
    }
}

private struct PyramidRow: View {
    let rank: Int
    let showsRank: Bool
    let answer: RevealedAnswer?
    /// Whether a clue has been taken for this row. The clue itself lives in
    /// the sheet now; the row only has to say that there is one to open.
    let hasClue: Bool
    let canHint: Bool
    /// Bumped once every ten seconds for the whole board.
    let waveTick: Int
    /// This row's place in the wave, in seconds behind the one below it.
    let waveDelay: Double
    /// Takes the clue, or reopens one already taken.
    let onClue: () -> Void
    /// Opens the player's career. Only ever called on a row with a name.
    let onTap: () -> Void

    /// 0 at rest, 1 at the top of this row's part of the wave.
    @State private var lift: CGFloat = 0
    /// Whether this row's flag is saying which country it is.
    @State private var namingCountry = false
    /// The flag badge's middle, in screen coordinates, and the label's own
    /// width — the two numbers that decide whether the label fits where it
    /// wants to go. See tipShift.
    @State private var badgeMidX: CGFloat = 0
    @State private var tipWidth: CGFloat = 0
    /// Shrinks the pill while the host holds it, so the half-second before a
    /// clue appears is not spent wondering whether the hold registered.
    @State private var holdingClue = false

    /// Whether this row offers a clue at all.
    ///
    /// The host sees one on every blank slot, because spending it is theirs
    /// to decide. Everybody else sees one only where a clue has already been
    /// taken — a button they cannot press is not information, it is a tease,
    /// and the room finding out which rows the host CONSIDERED is not
    /// something the game should leak.
    private var showsClueButton: Bool { answer == nil && (canHint || hasClue) }

    private var colours: (top: Color, bottom: Color) {
        guard let answer else { return BoardStyle.violet }
        return answer.wasMissed ? BoardStyle.missed : BoardStyle.green
    }

    // A blank row carries a button; a found row is tapped. They are never
    // both live, and neither is a long press any more.
    //
    // The hold had two problems a button does not. It was invisible — the
    // only thing on screen saying a clue existed was the clue, after you had
    // already spent it — and it was a race: the tap was a
    // `.simultaneousGesture` over the long press, which SwiftUI resolves in
    // favour of the inner gesture, so for a while the row did nothing at all.
    var body: some View {
        if answer == nil {
            capsule
        } else {
            capsule
                // Tap a row you have found to read that player's career.
                //
                // The haptic fires HERE, in the gesture itself, before
                // anything downstream can fail. A plain tap gesture has no
                // pressing callback, so without it the row gives nothing back
                // until the sheet arrives — and if the sheet is what is
                // broken, "the tap did not fire" and "the tap fired and
                // nothing came up" are the same silence.
                .onTapGesture {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    onTap()
                }
        }
    }

    /// Solid once the clue is up, faint while it is still the host's to spend
    /// — so a host glancing down the board can see what they have already
    /// given away without opening anything.
    ///
    /// Spending one is a hold; opening one already spent is a tap. The two
    /// are not the same act and must not cost the same: a clue is given to
    /// the whole room and cannot be taken back, and the host's thumb passes
    /// over ten of these looking for the row they want. Reopening is free, so
    /// it stays a tap.
    ///
    /// The word stays "Clue" either way. It names the thing, which does not
    /// change; the gesture is taught by the pill shrinking under the hold and
    /// by the voiceover label, not by relabelling the button mid-round.
    private var clueButton: some View {
        Text("Clue")
            .font(.display(11))
            .foregroundStyle(hasClue ? BoardStyle.violet.bottom : .white)
            .padding(.horizontal, 11)
            // Nearly the height of the row it sits in. A short pill on a
            // tall row reads as a label printed on the capsule rather
            // than something to press.
            .frame(height: 30)
            .background {
                Capsule()
                    .fill(hasClue ? AnyShapeStyle(.white.opacity(0.92)) : AnyShapeStyle(.black.opacity(0.28)))
            }
            .scaleEffect(holdingClue ? 0.94 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 1.0), value: holdingClue)
            .contentShape(Capsule())
            .onTapGesture {
                // Nothing to open yet. Said with a bump rather than silence,
                // because a button that ignores a tap and a button that is
                // broken look identical.
                guard hasClue else {
                    UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
                    return
                }
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                onClue()
            }
            .onLongPressGesture(minimumDuration: 0.45) {
                guard !hasClue else { return }
                // No haptic here. A bump that fires before the decision is
                // made promises a clue the board may then decline to give,
                // and a button that buzzes and does nothing reads as broken.
                // The commit confirms itself, where it commits.
                onClue()
            } onPressingChanged: { holding in
                holdingClue = holding && !hasClue
            }
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(hasClue ? "Open the clue for \(rank)" : "Hold to take a clue for \(rank)")
    }

    private var capsule: some View {
        ZStack {
            Capsule()
                .fill(
                    LinearGradient(
                        colors: [colours.top, colours.bottom],
                        startPoint: .top, endPoint: .bottom
                    )
                )
                // The web row carries a green glow when it lands; without it a
                // find reads as a colour swap rather than an event. A missed
                // answer gets none — it was not an achievement.
                .shadow(
                    color: answer?.wasMissed == false ? BoardStyle.green.top.opacity(0.55) : .clear,
                    radius: 9, y: 2
                )

            if let answer {
                HStack(spacing: 7) {
                    Text(answer.name.uppercased())
                        .font(.display(14))
                        .foregroundStyle(answer.wasMissed ? .white.opacity(0.75) : .white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                    if let flag = answer.flag, let country = answer.display {
                        flagBadge(flag, country: country)
                    } else if let badge = valueText(answer) {
                        Text(badge)
                            .font(.display(11))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .frame(minWidth: 24, minHeight: 22)
                            .background(Capsule().fill(.black.opacity(0.35)))
                    }
                }
                .padding(.horizontal, 12)
            } else {
                // The rank stays centred on the row rather than being pushed
                // along by the button, so the column of numbers reads
                // straight down whether or not a row has a clue on it.
                if showsRank {
                    Text("\(rank)")
                        .font(.display(17))
                        .foregroundStyle(.white.opacity(0.95))
                        .lineLimit(1)
                        .minimumScaleFactor(0.4)
                }
                if showsClueButton {
                    HStack {
                        Spacer()
                        clueButton
                    }
                    .padding(.trailing, 8)
                }
            }
        }
        // The row stands up and sits back down, like someone in the wave:
        // a little bigger and a little brighter, then back. A band of light
        // sliding across was tried first and read as a sheen ON the row
        // rather than the row itself moving.
        .brightness(0.16 * lift)
        .contentShape(Capsule())
        .scaleEffect(1 + 0.055 * lift)
        .onChange(of: waveTick) { _, tick in
            guard tick > 0 else { return }
            Task {
                try? await Task.sleep(for: .seconds(waveDelay))
                // Up a little faster than it comes down, so it reads as a
                // rise and a settle rather than a pulse. Slower than the
                // first attempt, which crossed the board quickly enough that
                // you saw a flicker rather than something travelling.
                withAnimation(.easeOut(duration: 0.28)) { lift = 1 }
                try? await Task.sleep(for: .seconds(0.28))
                withAnimation(.easeIn(duration: 0.42)) { lift = 0 }
            }
        }
    }

    /// A country, as its flag, with its name a tap away.
    ///
    /// The badge is a few millimetres wide at the end of a row, and the
    /// countries football is made of are "Bosnia and Herzegovina" and
    /// "Trinidad and Tobago" — names that wrapped onto two lines and pushed
    /// the player off his own row. A flag is the one way to say Czech
    /// Republic in the space available.
    ///
    /// It costs a tap to read the word, which is why the word is still
    /// reachable: a flag you do not recognise is worse than a name you
    /// cannot fit, and plenty of these are flags most people could not name.
    /// The tooltip is the same one a near miss gets in the guess feed, for
    /// the same reason — a second kind of tooltip would be a second thing to
    /// learn.
    ///
    /// Only the flag is tappable. The rest of the row still opens the career,
    /// and SwiftUI gives the inner gesture the tap, which is what the clue
    /// button on a blank row already relies on.
    private func flagBadge(_ flag: String, country: String) -> some View {
        flagMark(flag)
            // Where this badge sits on the screen, so the label above it can
            // be kept out of the margins. The bottom row is full width, which
            // puts the badge against the right edge, and "Bosnia and
            // Herzegovina" is wider than the space left beside it.
            .background {
                GeometryReader { g in
                    Color.clear
                        .onAppear { badgeMidX = g.frame(in: .global).midX }
                        .onChange(of: g.frame(in: .global).midX) { _, x in badgeMidX = x }
                }
            }
            .padding(.horizontal, 6)
            .frame(minWidth: 30, minHeight: 22)
            .background(Capsule().fill(.black.opacity(0.35)))
            // A 30x22 badge is half the size a thumb is owed, so the tap
            // area is grown past the paint rather than the paint past what
            // the row can spare.
            .padding(8)
            .contentShape(Capsule())
            .onTapGesture {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                withAnimation(.easeOut(duration: 0.15)) { namingCountry.toggle() }
            }
            .padding(-8)
            .overlay(alignment: .bottom) {
                if namingCountry {
                    countryTip(country)
                        // Clear of the badge, pointing down at it.
                        .offset(y: -26)
                        // Never clipped by the row above, and never in the
                        // way of a tap meant for it.
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }
            }
            .zIndex(1)
            .accessibilityLabel(country)
            .accessibilityAddTraits(.isButton)
    }

    /// The flag itself: a character, or one of the two the app carries as a
    /// picture because Unicode has none — Northern Ireland, which is not one
    /// of the three subdivisions Unicode encodes, and Yugoslavia, which has
    /// ended. The server marks those with an `asset:` name; the app knows no
    /// other geography, and a client that printed the mark as text would put
    /// "asset:yugoslavia" on the board.
    ///
    /// Both are drawn to the same HEIGHT as an emoji flag rather than the
    /// same width, because that is what makes them read as flags in a row of
    /// flags: real ones are not all one shape, and the Ulster banner is
    /// twice as wide as it is tall.
    @ViewBuilder
    private func flagMark(_ flag: String) -> some View {
        if flag.hasPrefix("asset:") {
            Image(flag == "asset:yugoslavia" ? "FlagYugoslavia" : "FlagNorthernIreland")
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(height: 14)
                .clipShape(RoundedRectangle(cornerRadius: 1.5))
                // A hairline, because both of these are mostly white and
                // would otherwise bleed into the badge behind them.
                .overlay(
                    RoundedRectangle(cornerRadius: 1.5)
                        .strokeBorder(.white.opacity(0.3), lineWidth: 0.5)
                )
        } else {
            // Bigger than the number it replaces: a flag is a picture, and
            // at 11pt the difference between two tricolours is nothing.
            Text(flag).font(.system(size: 15))
        }
    }

    /// The label, and under it an arrow still pointing at the badge.
    ///
    /// Only the label slides: the arrow stays over the flag, because an
    /// arrow that moved with the label would point at the row next door.
    private func countryTip(_ text: String) -> some View {
        VStack(spacing: 0) {
            Text(text)
                .font(.body(13, weight: .semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 12)
                .frame(height: 26)
                .background(Capsule().fill(Color.black.opacity(0.92)))
                .background {
                    GeometryReader { g in
                        Color.clear
                            .onAppear { tipWidth = g.size.width }
                            .onChange(of: g.size.width) { _, w in tipWidth = w }
                    }
                }
                .offset(x: tipShift)
            Arrow()
                .fill(Color.black.opacity(0.92))
                .frame(width: 10, height: 5)
        }
        .shadow(color: .black.opacity(0.45), radius: 8, y: 3)
    }

    /// How far the label has to move to stay on screen, centred being 0.
    ///
    /// Zero until the first layout has measured both, which clamps to
    /// nothing — right, since a label of no width cannot overhang anything.
    private var tipShift: CGFloat {
        guard tipWidth > 0, badgeMidX > 0 else { return 0 }
        let screen = UIScreen.main.bounds.width
        let margin: CGFloat = 10
        let wanted = badgeMidX - tipWidth / 2
        let limit = screen - tipWidth - margin
        let clamped = limit < margin ? margin : min(max(wanted, margin), limit)
        return clamped - wanted
    }

    /// What goes in the badge, or nothing at all. See BoardStyle.badgeText,
    /// which the review screen calls too.
    private func valueText(_ answer: RevealedAnswer) -> String? {
        BoardStyle.badgeText(value: answer.value, unit: answer.unit, display: answer.display)
    }

}


