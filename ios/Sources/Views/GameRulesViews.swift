import SwiftUI

/// Hearts, full for what is left and hollow for what has gone.
struct LivesView: View {
    let left: Int
    let total: Int
    var size: CGFloat = 13

    var body: some View {
        HStack(spacing: size * 0.25) {
            ForEach(0..<total, id: \.self) { i in
                Image(systemName: i < left ? "heart.fill" : "heart")
                    .font(.system(size: size, weight: .semibold))
                    .foregroundStyle(i < left ? Color(red: 0.97, green: 0.44, blue: 0.44) : .white.opacity(0.3))
            }
        }
        .accessibilityElement()
        .accessibilityLabel(left == 1 ? "1 life left" : "\(left) lives left")
    }
}

/// Whose turn it is and what is left to lose, under the question. Takes no
/// space in a game that has neither.
struct RoundStatusLine: View {
    @Environment(RoomStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let live = store.round?.isLive == true
        let turn = store.turnLabel
        let mine = turn != nil && store.canGuess
        let lives = live ? store.livesLeft : nil
        let over = !live && store.round?.outOfLives == true

        if turn != nil || lives != nil || over {
            HStack(spacing: 10) {
                if let text = over ? "Out of lives" : turn {
                    Text(text)
                        .font(.body(14, weight: .bold))
                        .foregroundStyle(mine ? .black : .white)
                        .lineLimit(1)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 5)
                        .background(mine ? BoardStyle.green.top : .white.opacity(0.12), in: Capsule())
                }
                if let lives, let total = store.state?.lives {
                    LivesView(left: lives, total: total)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, 8)
            .animation(.easeOut(duration: reduceMotion ? 0 : 0.2), value: turn)
        }
    }
}

/// Unlimited, or one to five.
struct LivesPicker: View {
    @Binding var lives: Int?

    var body: some View {
        HStack(spacing: 6) {
            option(nil)
            ForEach(GameRules.livesRange, id: \.self) { option($0) }
        }
    }

    private func option(_ value: Int?) -> some View {
        let selected = lives == value
        return Button { lives = value } label: {
            (value.map { Text("\($0)") } ?? Text(Image(systemName: "infinity")))
                .font(.body(15, weight: .semibold))
                .foregroundStyle(selected ? .black : .white)
                .frame(maxWidth: .infinity)
                .frame(height: 44)
                .background(selected ? BoardStyle.green.top : BoardStyle.titleBand,
                            in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(value.map { $0 == 1 ? "1 life" : "\($0) lives" } ?? "Unlimited lives")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Any year, then each year from the newest, for a Picker to hold.
struct BirthYearOptions: View {
    var body: some View {
        Text(GameRules.bornLabel(nil)).tag(Int?.none)
        ForEach(GameRules.birthYears, id: \.self) { Text(GameRules.bornLabel($0)).tag(Int?.some($0)) }
    }
}
