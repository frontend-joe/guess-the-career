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
// sheet in the app.
struct SheetCloseButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 15, weight: .semibold))
                // White, said out loud.
                //
                // A toolbar button with no opinion about its colour takes the
                // accent, and the accent here is blue — so the X read as a
                // link rather than as window furniture. `Button(role: .close)`
                // was the other attempt at this and went further the same way:
                // the role is drawn PROMINENT, a filled blue disc with a white
                // mark, which is a button asking to be pressed rather than a
                // way out of a sheet that is already open.
                //
                // The glass disc under it is the system's, from the toolbar.
                // Only what sits on top of it is ours.
                .foregroundStyle(.white)
        }
        .tint(.white)
        .accessibilityLabel("Close")
    }
}
