import SwiftUI

// The player card, opened by tapping a row you have already found.
//
// A port of client/src/components/PlayerInfoModal.tsx, with one deliberate
// omission: the web modal draws a club crest beside every stint, resolved by
// a Wikipedia lookup per club from the browser. That is a round trip a row
// and a second image pipeline, for a 16pt badge, on a screen that is already
// carrying four video tracks. The names and the numbers are the content.
//
// Dark, like the clue sheet and the rest of the room. The web modal is light
// because the web game is, and carrying that over made the one light surface
// in a dark app — a flashbang mid-round. Every colour here is semantic, so the
// card inherits the app's scheme instead of pinning its own.
struct PlayerCardSheet: View {
    /// Null when the board has a name but no footballer behind it. The sheet
    /// still opens and says so, rather than the row ignoring the tap.
    let footballerId: Int?
    /// Shown while the card loads, so the sheet opens with the name already
    /// on it rather than a title that arrives half a second later.
    let name: String
    /// Where this player placed on the board that turned them down — "13th
    /// (4 goals)" — for a card opened from a near-miss chip. Nil everywhere
    /// else: a row on the board is already standing at its own rank, and
    /// saying it again under the name would be the board reading itself back.
    ///
    /// Drawn above the career rather than beside the name, and outside the
    /// loaded card, because it is known the instant the sheet opens and is
    /// still true when nothing loads at all.
    var placing: String? = nil

    @Environment(\.dismiss) private var dismiss
    @State private var card: FootballerCard?
    @State private var failed = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 0) {
                    if let placing, !placing.isEmpty {
                        nearMiss(placing)
                    }
                    if let card {
                        bio(card)
                        // The order a career happened in. Youth only
                        // appears for players whose page has it, which is
                        // most of the modern ones and few of the old.
                        career("Youth career", card.youth, counts: nil)
                        career("Senior career", card.senior)
                        career("International career", card.international, counts: "Caps (Gls)")
                    } else if footballerId == nil {
                        // Either this answer has no footballer record at all,
                        // or the round was played before the board started
                        // logging who its rows are. Nothing to fetch.
                        message("No career on file for this one.")
                    } else if failed {
                        message("Couldn't load this player.")
                    } else {
                        ProgressView().padding(.vertical, 60)
                    }
                }
            }
            // The player's name, in the bar, exactly as the clue sheet puts
            // its own title there.
            //
            // This card used to draw its header by hand, because an EARLIER
            // version of it carried a bar with the default title display mode
            // and that bar re-laid itself out as the sheet settled — the
            // jiggle on open. Inline is what the clue sheet uses and what
            // does not move. A hand-drawn imitation of the bar was the other
            // way out and it was not close enough: the X took the accent
            // tint, and the disc behind it sat heavier than the system's.
            .navigationTitle(card?.name ?? name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    SheetCloseButton { dismiss() }
                }
            }
        }
        // Half height, not full. The card is a dozen rows of career; opening
        // it at full height left most of the sheet empty.
        .presentationDetents([.medium, .large])
        .task {
            guard let footballerId else { return }
            do { card = try await API.footballerCard(id: footballerId) }
            catch { failed = true }
        }
    }

    // MARK: - Pieces

    /// The one thing the board never says out loud: how close that was.
    ///
    /// Orange, like the chip it was opened from, so the two read as the same
    /// fact seen twice rather than as two different claims about the player.
    private func nearMiss(_ placing: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.down.right.circle.fill")
            Text("\(placing) — just below the board")
                .font(.body(13, weight: .semibold))
            Spacer(minLength: 0)
        }
        .foregroundStyle(Color.orange)
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.14))
        .overlay(alignment: .bottom) { Divider() }
    }

    private func message(_ text: String) -> some View {
        Text(text)
            .font(.body(13))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 60)
    }

    @ViewBuilder
    private func bio(_ card: FootballerCard) -> some View {
        VStack(spacing: 0) {
            bioRow("Full name", card.fullName)
            bioRow("Date of birth", card.bornLong)
            bioRow("Birth place", card.birthplace)
            bioRow("Nationality", card.nationality)
            bioRow("Position", card.position)
            bioRow("Height", heightText(card.heightCm))
        }
    }

    @ViewBuilder
    private func bioRow(_ label: String, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            HStack(alignment: .top, spacing: 12) {
                Text(label)
                    .font(.body(13, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 104, alignment: .leading)
                Text(value)
                    .font(.body(13))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            Divider()
        }
    }

    @ViewBuilder
    /// `counts` is the heading over the numbers column, or nil for a career
    /// that has no numbers. A youth spell is years and a badge and nothing
    /// else — Wikipedia prints no appearances for one — and an empty column
    /// of zeroes would read as "played, never got on" rather than "not
    /// recorded".
    private func career(_ title: String, _ stints: [CardStint], counts: String? = "Apps (Gls)") -> some View {
        if !stints.isEmpty {
            HStack {
                Text(title).font(.display(13))
                Spacer()
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            // A band that lifts off the sheet rather than one of a fixed
            // grey, so it reads as a section header in either scheme.
            .background(.fill.tertiary)
            .overlay(alignment: .bottom) { Divider() }
            .overlay(alignment: .top) { Divider() }

            HStack(spacing: 8) {
                Text("Years").frame(width: 72, alignment: .leading)
                Text("Team").frame(maxWidth: .infinity, alignment: .leading)
                if let counts {
                    Text(counts).frame(width: 74, alignment: .trailing)
                }
            }
            .font(.body(11, weight: .medium))
            .foregroundStyle(.tertiary)
            .padding(.horizontal, 14)
            .padding(.vertical, 5)

            // Nothing in the payload identifies a stint — a player can have
            // two spells at one club across the same years — so the row's
            // place in the list is the only honest identity it has.
            ForEach(Array(stints.enumerated()), id: \.offset) { _, stint in
                stintRow(stint, showsCounts: counts != nil)
            }
        }
    }

    private func stintRow(_ stint: CardStint, showsCounts: Bool = true) -> some View {
        let parts = stint.parts
        return VStack(spacing: 0) {
            Divider()
            HStack(alignment: .top, spacing: 8) {
                Text(stint.years)
                    .font(.body(12))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .frame(width: 72, alignment: .leading)
                HStack(spacing: 5) {
                    // The arrow is how Wikipedia says "out on loan", and it
                    // is worth keeping: a row of 6 appearances reads very
                    // differently once you can see it was a loan spell.
                    if parts.tag == "loan" {
                        Text("→").font(.body(12)).foregroundStyle(.tertiary)
                    }
                    Text(parts.tag == nil ? parts.name : "\(parts.name) (\(parts.tag!))")
                        .font(.body(12))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if showsCounts {
                    Text(stint.appsGoals)
                        .font(.body(12))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .frame(width: 74, alignment: .trailing)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
        }
    }

    /// "1.78 m (5 ft 10 in)", as the web modal writes it.
    private func heightText(_ cm: Int?) -> String? {
        guard let cm, cm > 0 else { return nil }
        let inches = Int((Double(cm) / 2.54).rounded())
        return String(format: "%.2f m (%d ft %d in)", Double(cm) / 100, inches / 12, inches % 12)
    }
}
