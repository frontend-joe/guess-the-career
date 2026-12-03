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

    @ViewBuilder
    var body: some View {
        if #available(iOS 26, *) {
            // The system's own close button, label and all.
            //
            // This started as a hand-rolled `Image(systemName: "xmark")` at a
            // size and weight I picked, which is the part that was wrong: the
            // symbol came out small against the glass and took the accent
            // tint, so it read as a blue link rather than a piece of window
            // furniture. The close ROLE is Apple's answer to that question —
            // it draws the glyph at the metrics and in the colour the
            // platform uses everywhere else, and it keeps doing so when those
            // change under us. Nothing to pick, nothing to keep in step.
            Button(role: .close, action: action)
        } else {
            // No role before 26, so the long-standing stand-in: the filled
            // circle variant, which carries its own disc and its own grey
            // rather than asking a bare glyph to hold the corner on its own.
            Button(action: action) {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 22))
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(.secondary)
            }
            .accessibilityLabel("Close")
        }
    }
}
