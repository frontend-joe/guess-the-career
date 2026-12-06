import SwiftUI

/// One name, several answers.
///
/// "Hughes" on Northern Irish Premier League appearances is Aaron at 1st and
/// Michael at 9th, and the server has always given the guesser both — nobody
/// shouting "Hughes" at that board means one particular Hughes. What the game
/// never did was say so. Two rows turn green in the same instant, the feed
/// shows a single chip, and from across the room the best guess of the round
/// is indistinguishable from two people answering at once.
///
/// Drawn on the same card as the discovery banner and in a different colour,
/// because it is a different thing: a discovery is the database learning
/// something, a sweep is somebody playing well. Cyan against a board of green
/// and violet with gold already spoken for.
struct SweepBanner: View {
    @Environment(RoomStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let cyan = Color(red: 0.35, green: 0.86, blue: 0.95)
    private static let ink = Color(red: 0.02, green: 0.11, blue: 0.14)

    var body: some View {
        if let took = store.sweep {
            content(took)
                .transition(
                    reduceMotion
                        ? .opacity
                        : .scale(scale: 0.82).combined(with: .opacity)
                )
                .animation(
                    reduceMotion ? .easeOut(duration: 0.2)
                                 : .spring(response: 0.42, dampingFraction: 0.72),
                    value: store.sweep
                )
        }
    }

    @ViewBuilder
    private func content(_ took: Sweep) -> some View {
        VStack(spacing: 6) {
            Text(headline(took.names.count))
                .font(.body(11, weight: .heavy))
                .tracking(1.6)
                .foregroundStyle(Self.ink.opacity(0.65))

            // The word that did it, which is the thing worth showing big.
            // The names are underneath because they are the proof, not the
            // claim.
            Text(took.raw.uppercased())
                .font(.display(22))
                .tracking(-0.4)
                .foregroundStyle(Self.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)

            Text(credit(took))
                .font(.body(13, weight: .semibold))
                .foregroundStyle(Self.ink.opacity(0.78))
                .lineLimit(3)
                .multilineTextAlignment(.center)
        }
        .bannerCard(Self.cyan)
        .onTapGesture { store.clearSweep() }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(headline(took.names.count)). \(credit(took))")
    }

    /// Two and three are words; past that the numeral is clearer than
    /// spelling it, and nobody has ever needed to read "seven in one".
    private func headline(_ count: Int) -> String {
        switch count {
        case 2: return "TWO IN ONE"
        case 3: return "THREE IN ONE"
        default: return "\(count) IN ONE"
        }
    }

    /// Who said it and who they got — in board order, read as a sentence.
    private func credit(_ took: Sweep) -> String {
        let list = ListFormatter.localizedString(byJoining: took.names)
        guard let who = store.displayName(ofParticipant: took.byParticipantId) else {
            return list
        }
        return "\(who) got \(list)"
    }
}
