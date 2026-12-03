import SwiftUI

// One way out of a sheet, and one way a sheet says what it is.
//
// There used to be four. The clue sheet closed with an X in a navigation bar,
// the player card with a bare X floating at the end of its own header, the
// lookup with a hand-drawn disc behind an X, and History and the round picker
// with words — "Done" and "Cancel" — in opposite corners from each other.
// Nothing was wrong with any one of them; the problem was all four at once, in
// an app where you open three of them in a minute and have to find the exit
// somewhere new each time.
//
// So: the title centred and inline, the close button an X at the trailing
// edge, on every sheet. The shape is the navigation bar's, because that is the
// one the clue sheet already had and the one iOS draws for free.

/// The X itself, for a sheet that already has a navigation bar to hang it in.
///
/// Inside a `ToolbarItem` the system supplies the circular glass behind it on
/// iOS 26, which is why this is the bare symbol and not a styled disc: the
/// point is to let the platform draw its own control rather than imitate one
/// badly next to it.
struct SheetCloseButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 13, weight: .bold))
        }
        .accessibilityLabel("Close")
    }
}

/// The same bar, drawn by hand, for the two sheets that do not have one.
///
/// The player card and the lookup both open at `.medium`, and both lost a
/// navigation bar on purpose: a real bar lays itself out again as the
/// presentation settles, which is what the jiggle on open was. A plain HStack
/// does not move. So this reproduces the bar's LOOK — centred inline title,
/// trailing X on glass — without taking the bar's behaviour back.
struct SheetHeader: View {
    let title: String
    let onClose: () -> Void

    var body: some View {
        ZStack {
            // Centred against the SHEET, not against what is left after the
            // button. A title laid out beside the X drifts left by half the
            // button every time, and the two sheets that use this sit next to
            // three that do not, where the system centres it properly.
            Text(title)
                .font(.body(17, weight: .semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .padding(.horizontal, 52)

            HStack {
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.primary)
                        .frame(width: 30, height: 30)
                        .background { SheetCloseDisc() }
                        // 30 is what the bar draws; 44 is what a thumb needs.
                        // The difference is hit area, not ink.
                        .frame(width: 44, height: 44)
                        .contentShape(.circle)
                }
                .accessibilityLabel("Close")
            }
        }
        .padding(.horizontal, 10)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }
}

/// The disc behind a hand-drawn X: the system's own material where there is
/// one, and the app's existing fallback where there is not.
private struct SheetCloseDisc: View {
    var body: some View {
        if #available(iOS 26, *) {
            Circle().fill(GlassStyle.disc).glassEffect(.regular, in: .circle)
        } else {
            Circle().fill(GlassStyle.disc)
                .overlay { Circle().strokeBorder(.white.opacity(0.12), lineWidth: 0.5) }
        }
    }
}
