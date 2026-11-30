import SwiftUI

// Looking a player up without leaving the room.
//
// Somebody has half a name in their head and wants to check it before they
// say it out loud — "was Ameobi at Bolton or wasn't he" — and until now that
// meant putting the phone down, opening a browser, and dropping out of the
// video call to do it. The question is thirty seconds of the game either way;
// the difference is whether it happens in here.
//
// Type a word, press search, get a list, tap a name to open the same career
// card the board opens. No autocomplete: a lookup per keystroke is a request
// per keystroke from every phone in the room, against a LIKE over three and a
// half thousand rows, on a server already carrying the video — to save a tap.
struct PlayerLookupSheet: View {
    @Environment(\.dismiss) private var dismiss

    @State private var query = ""
    @State private var results: [PlayerLookupResult] = []
    /// What was actually searched for, as opposed to what is in the box now.
    /// "No player called X" has to name the word that found nothing, or it
    /// reads as a verdict on what you are halfway through typing.
    @State private var searched: String?
    @State private var loading = false
    @State private var failed = false
    @State private var showing: PlayerLookupResult?
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 0) {
            header
            field
            Divider()
            body(for: results)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        // Open with the keyboard up. The sheet exists to be typed into, and
        // asking for a tap on the only field on the screen is asking for
        // nothing.
        .onAppear { typing = true }
        .sheet(item: $showing) { player in
            PlayerCardSheet(footballerId: player.id, name: player.name)
                .presentationDragIndicator(.visible)
        }
    }

    // MARK: - Pieces

    private var header: some View {
        HStack {
            Text("Look up a player")
                .font(.display(17))
            Spacer()
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 30, height: 30)
                    .background(Color.primary.opacity(0.08), in: Circle())
            }
            .accessibilityLabel("Close")
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 10)
    }

    private var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Surname, or part of one", text: $query)
                .font(.body(16))
                .textInputAutocapitalization(.words)
                .autocorrectionDisabled()
                // The keyboard's own key does it, because that is the key a
                // thumb is already over after typing a word.
                .submitLabel(.search)
                .onSubmit { search() }
                .focused($typing)
            if !query.isEmpty {
                Button { clear() } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .accessibilityLabel("Clear")
            }
            Button("Search") { search() }
                .font(.body(14, weight: .semibold))
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                // Two characters is the server's floor as well: one letter is
                // four hundred names and nobody is looking anybody up with it.
                .disabled(query.trimmingCharacters(in: .whitespaces).count < 2)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
    }

    @ViewBuilder private func body(for results: [PlayerLookupResult]) -> some View {
        if loading {
            spread { ProgressView() }
        } else if failed {
            spread { message("Couldn't search just now.") }
        } else if let searched, results.isEmpty {
            spread {
                VStack(spacing: 6) {
                    message("Nobody called “\(searched)”.")
                    // The database is not the game's authority on who exists,
                    // it is what the game has been taught so far. Somebody
                    // absent from here can still be shouted at the board and
                    // learned on the spot, and a flat "no" would be telling
                    // the room the opposite.
                    Text("They may still count — say it and see.")
                        .font(.body(12))
                        .foregroundStyle(.tertiary)
                        .multilineTextAlignment(.center)
                }
            }
        } else if searched == nil {
            spread { message("Type a name and press search.") }
        } else {
            List(results) { player in
                Button { showing = player } label: { row(player) }
                    .buttonStyle(.plain)
            }
            .listStyle(.plain)
        }
    }

    private func row(_ player: PlayerLookupResult) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(player.name)
                    .font(.body(15, weight: .semibold))
                    .lineLimit(1)
                // The club and the span, because two players share a name far
                // more often than they share a name and a club. Three Scott
                // Parkers are a list; "Scott Parker — Tottenham Hotspur,
                // 1997–2017" is an answer.
                if let detail = detail(player) {
                    Text(detail)
                        .font(.body(12))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }

    /// Club, years and nationality, in that order of usefulness, skipping
    /// whichever the database does not have.
    private func detail(_ player: PlayerLookupResult) -> String? {
        let parts = [player.club, player.years, player.nationality].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func message(_ text: String) -> some View {
        Text(text)
            .font(.body(13))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
    }

    private func spread<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack { Spacer(); content(); Spacer() }
            .frame(maxWidth: .infinity)
    }

    // MARK: - Doing it

    private func search() {
        let term = query.trimmingCharacters(in: .whitespaces)
        guard term.count >= 2 else { return }
        typing = false
        loading = true
        failed = false
        Task {
            do { results = try await API.lookupPlayers(query: term) }
            catch {
                results = []
                failed = true
            }
            searched = term
            loading = false
        }
    }

    private func clear() {
        query = ""
        results = []
        searched = nil
        failed = false
        typing = true
    }
}
