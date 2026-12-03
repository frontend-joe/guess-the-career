import SwiftUI

// One way out of a sheet.
//
// There used to be four. The clue sheet closed with an X in a navigation bar,
// the player card with a bare X floating at the end of its own header, the
// lookup with a hand-drawn disc behind an X, and History and the round picker
// with words — "Done" and "Cancel" — in opposite corners from each other.
// Nothing was wrong with any one of them; the problem was all four at once, in
// an app where you open three of them in a minute and have to find the exit
// somewhere new each time.
//
// So: the title centred and inline, this button at the trailing edge, on every
// sheet in the app. The shape is the navigation bar's, because every sheet now
// has a real one — including the two that for a while tried to draw the bar's
// appearance by hand. That did not work. iOS 26 renders a toolbar button as a
// symbol on circular glass with its own tint and its own weight, and an
// HStack's best imitation of it came out blue where the real one is white,
// with a flatter, heavier disc behind it. Standing a copy next to the original
// makes the gap obvious in a way that having only the copy never would.
struct SheetCloseButton: View {
    let action: () -> Void

    var body: some View {
        // Deliberately the bare symbol: inside a `ToolbarItem` the system
        // supplies the glass, the tint and the hit area. The point is to let
        // the platform draw its own control rather than imitate one badly
        // beside it.
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 13, weight: .bold))
        }
        .accessibilityLabel("Close")
    }
}
