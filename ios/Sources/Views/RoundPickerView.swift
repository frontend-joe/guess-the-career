import SwiftUI

// Round types first, then the rounds of one type.
//
// Thousands of rounds in a single list is only any use to somebody who already
// knows the one they want, so that is what the search at the top is for: it
// looks across every type. Everybody else starts from what kind of round they
// fancy.
struct RoundPickerView: View {
    @Environment(RoomStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    /// The introduction only talks about football, so it only offers it.
    var footballOnly = false
    /// The year a game not made yet will start from. In a room, the room says.
    var bornFrom: Int?
    /// Given the pick instead of freezing it, for choosing a round before
    /// there is a room to freeze it in.
    var onPick: ((PoolRound) -> Void)?

    @State private var types: [RoundType] = []
    @State private var rounds: [PoolRound] = []
    @State private var query = ""
    @State private var loading = true
    // Which round is being frozen. Picking one is not instant — the server
    // derives the ten answers at that moment, and the slowest boards take a
    // few seconds — and until this existed the tap looked like it had missed:
    // the list just sat there.
    @State private var freezing: Int?

    private var kinds: [(name: String, types: [RoundType])] {
        var out: [(name: String, types: [RoundType])] = []
        for type in types {
            if out.last?.name == type.kind { out[out.count - 1].types.append(type) }
            else { out.append((type.kind, [type])) }
        }
        return out
    }

    var body: some View {
        NavigationStack {
            Group {
                if loading {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if rounds.isEmpty {
                    ContentUnavailableView {
                        Label("Couldn\u{2019}t load the rounds", systemImage: "wifi.slash")
                    } actions: {
                        Button("Try again") { Task { await load() } }
                    }
                } else if !query.trimmed.isEmpty || types.isEmpty {
                    roundList(rounds, matching: query)
                } else {
                    List {
                        ForEach(kinds, id: \.name) { kind in
                            Section(kind.name) {
                                ForEach(kind.types) { type in
                                    NavigationLink(value: type) { typeRow(type) }
                                }
                            }
                        }
                    }
                }
            }
            // Searchable lives out here, not on the List: the List is gone
            // whenever nothing matches, and a search field that leaves the
            // view tree takes the keyboard — and your half-typed word —
            // with it.
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Search every round")
            .navigationTitle("Choose a round type")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: RoundType.self) { type in
                RoundsOfType { search in
                    roundList(rounds.filter { $0.type == type.slug }, matching: search)
                }
                .navigationTitle(type.label)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { closeButton }
            }
            .toolbar { closeButton }
            .task { await load() }
        }
    }

    // Trailing, like every other sheet. Picking a round is not a form you
    // abandon, it is a list you back out of, and the X is where the thumb has
    // already learned to look.
    private var closeButton: some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            SheetCloseButton { dismiss() }
        }
    }

    private func typeRow(_ type: RoundType) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(type.label)
                Text(type.example)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Text("\(type.rounds)")
                .font(.footnote.monospacedDigit())
                .foregroundStyle(.secondary)
                .accessibilityLabel("\(type.rounds) rounds")
        }
    }

    @ViewBuilder
    private func roundList(_ pool: [PoolRound], matching query: String) -> some View {
        let q = query.trimmed.lowercased()
        let matches = Array((q.isEmpty ? pool : pool.filter { $0.title.lowercased().contains(q) }).prefix(200))
        if matches.isEmpty {
            Text("Nothing matches \u{201C}\(query.trimmed)\u{201D}.")
                .font(.callout)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            List(matches) { roundRow($0) }
                // No second tap while the first is still working: it would
                // freeze a different round over the top of this one and the
                // host would get whichever answer landed last.
                .disabled(freezing != nil)
        }
    }

    private func roundRow(_ round: PoolRound) -> some View {
        Button { pick(round) } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    // Dimmed rather than hidden or disabled: a round you have
                    // played is still a round you might want again, with
                    // different people or on a night the first one went badly.
                    //
                    // No schedule date. It is the solo web game's calendar
                    // talking, and a room plays whichever round the host picks.
                    Text(round.title).foregroundStyle(round.played ? .secondary : .primary)
                    if round.played {
                        Label(playedLabel(round), systemImage: "checkmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 8)
                // The spinner takes the badge's place rather than sitting next
                // to it, so the row that is working is the row you tapped and
                // the list does not reflow under your thumb.
                if freezing == round.roundId {
                    ProgressView()
                } else if let grade = round.grade {
                    GradeBadge(grade: grade)
                }
            }
            // Everything else fades back: one round is being built and the
            // others are not choices any more until it is.
            .opacity(freezing == nil || freezing == round.roundId ? 1 : 0.4)
        }
    }

    private func pick(_ round: PoolRound) {
        guard freezing == nil else { return }
        if let onPick {
            onPick(round)
            dismiss()
            return
        }
        freezing = round.roundId
        Task {
            await store.freezeRound(roundId: round.roundId)
            freezing = nil
            dismiss()
        }
    }

    /// "Played 1 Nov", or how many times if it has come round more than once.
    ///
    /// Reads as a sentence rather than a count on its own, because the host is
    /// scanning a list of a couple of thousand rounds and a bare "3" next to a
    /// title could mean anything.
    private func playedLabel(_ round: PoolRound) -> String {
        let count = round.playedCount ?? 0
        let when = round.lastPlayedAt.flatMap(Self.day.date(from:)).map(Self.short.string(from:))
        let times = count > 1 ? "Played \(count) times" : "Played"
        guard let when else { return times }
        return count > 1 ? "\(times), last \(when)" : "Played \(when)"
    }

    // SQLite hands back UTC with a space in the middle, which no built-in
    // SwiftUI formatter reads.
    private static let day: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        f.timeZone = TimeZone(identifier: "UTC")
        return f
    }()

    private static let short: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("d MMM")
        return f
    }()

    private func load() async {
        loading = true
        let born = bornFrom ?? store.state?.bornFrom
        let categories = footballOnly
            ? ["football"]
            : ((try? await API.tenableCategories()) ?? []).map(\.slug)
        var pool: [PoolRound] = []
        for category in categories {
            pool += (try? await API.roundPool(category: category, bornFrom: born)) ?? []
        }
        let held = Set(pool.compactMap(\.type))
        types = ((try? await API.roundTypes(bornFrom: born)) ?? []).filter { held.contains($0.slug) }
        rounds = pool
        loading = false
    }
}

/// One type's rounds, with a search of its own: the field at the top level
/// looks everywhere, and this one only in here.
private struct RoundsOfType<Content: View>: View {
    @ViewBuilder let content: (String) -> Content
    @State private var query = ""

    var body: some View {
        content(query).searchable(text: $query, prompt: "Filter these rounds")
    }
}

/// How hard the round is, as a word rather than a number.
///
/// The pool size is what decides it and is deliberately NOT printed. "11
/// answers" invites the host to work out their own rule from it, and the rule
/// is counter-intuitive enough — small pool, hard round — that half of them
/// would read the number the other way round and distrust the label. One word,
/// or nothing.
struct GradeBadge: View {
    let grade: RoundGrade

    var body: some View {
        Text(grade.label)
            .font(.body(11, weight: .semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(tint.opacity(0.15), in: Capsule())
    }

    /// Green, amber, red. The one place in this app a traffic light is the
    /// right answer: it is a three-point scale and nobody needs it explained.
    private var tint: Color {
        switch grade {
        case .easy: Color(red: 0.29, green: 0.87, blue: 0.50)
        case .medium: Color(red: 0.98, green: 0.75, blue: 0.29)
        case .hard: Color(red: 0.97, green: 0.44, blue: 0.44)
        }
    }
}
