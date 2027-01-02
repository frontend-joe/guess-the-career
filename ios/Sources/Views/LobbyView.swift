import SwiftUI

// Hosting needs an account; joining needs a name and nothing else. That
// asymmetry is the product, not a shortcut — asking the friend you are already
// on a call with to sign up is how you end up playing on your own.
struct LobbyView: View {
    @Environment(RoomStore.self) private var store

    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var displayName = ""
    @State private var busy = false

    /// Whether this phone already knew its own name when the lobby appeared.
    ///
    /// Drives the wording and nothing else: a returning guest is told the name
    /// is theirs to change, rather than asked for one as though the app had
    /// never met them.
    @State private var remembered = false

    /// How the game being created is played. Decided here because it cannot be
    /// decided later: with video off nobody dials LiveKit at all, and turning
    /// it on mid-game would mean reconnecting everybody.
    @State private var rules = GameRules()

    /// The host's name, and the one the server last confirmed.
    ///
    /// Two of them so that saving can be skipped when nothing was typed. A
    /// signed-in host had no way to change this at all — the name on their
    /// tile was whatever their email started with, which for the only account
    /// that exists is "admin".
    @State private var hostName = ""
    @State private var savedHostName = ""

    /// Which field is up, so an action can put it away. Without this the
    /// password field keeps first responder while signing in swaps the whole
    /// section out from under it, and SwiftUI leaves the keyboard standing —
    /// over the lobby, and then over the room you create next.
    @FocusState private var focus: Field?

    private enum Field { case code, displayName, email, password, hostName }

    var body: some View {
        NavigationStack {
            Form {
                if !store.rooms.isEmpty {
                    Section("Your games") { RoomRows() }
                }

                Section("Join a game") {
                    TextField("Code", text: $code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.system(.body, design: .monospaced))
                        .focused($focus, equals: .code)
                    TextField("Your name", text: $displayName)
                        .textInputAutocapitalization(.words)
                        .focused($focus, equals: .displayName)
                    if remembered {
                        Text("This phone remembers you. Change it here if you want a different name on your card.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Button("Join") { run { try await join() } }
                        .disabled(busy || code.trimmed.isEmpty || displayName.trimmed.isEmpty)
                }

                Section("Host a game") {
                    if store.accessToken == nil {
                        TextField("Email", text: $email)
                            .textInputAutocapitalization(.never)
                            .keyboardType(.emailAddress)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .email)
                        SecureField("Password", text: $password)
                            .focused($focus, equals: .password)
                        Button("Sign in") { run { try await signIn() } }
                            .disabled(busy || email.trimmed.isEmpty || password.isEmpty)
                    } else {
                        // Editable, and saved on the way into the room rather
                        // than behind a Save button: the only moment anybody
                        // cares what their name is, is the moment before
                        // everybody else can see it.
                        TextField("Your name", text: $hostName)
                            .textInputAutocapitalization(.words)
                            .focused($focus, equals: .hostName)
                            .onSubmit { run { try await saveHostName() } }
                        Picker("Mode", selection: $rules.mode) {
                            Text("Collaborate").tag(GameMode.collaborate)
                            Text("Take turns").tag(GameMode.turns)
                        }
                        note(rules.modeDetail)
                        Picker("Lives", selection: $rules.lives) {
                            Image(systemName: "infinity").accessibilityLabel("Unlimited").tag(Int?.none)
                            ForEach(GameRules.livesRange, id: \.self) { Text("\($0)").tag(Int?.some($0)) }
                        }
                        note(rules.livesDetail)
                        Picker("Players born", selection: $rules.bornFrom) {
                            BirthYearOptions()
                        }
                        note(rules.bornDetail)
                        Toggle("Video call", isOn: $rules.video)
                        note(rules.video
                             ? "Everyone sees and hears each other."
                             : "No camera or microphone \u{2014} just the board and the guesses.")
                        note("None of this can be changed once the game is created.")
                        Button("Create a room") { run { try await create() } }
                            .disabled(busy || hostName.trimmed.isEmpty)
                    }
                }

                Section {
                    Button("How it works") { store.openOnboarding() }
                    NavigationLink("Notifications") { NotificationSettingsView() }
                }

                if let error = store.error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Football Tenable")
            .disabled(busy)
            // An invite link fills the code in, and on a phone that already
            // knows its own name that is everything the join needed.
            // A host who was already signed in when the app launched never
            // passes through signIn(), so the name is fetched here too.
            .task(id: store.accessToken) { await loadHostName() }
            .task(id: store.accessToken) { await store.loadRooms() }
            // The name this handset last played under. A guest has no account
            // and never will, so the phone itself is the login: whoever is
            // holding it is whoever held it last week.
            .task {
                guard displayName.isEmpty, let saved = PushStore.shared.savedDisplayName else { return }
                displayName = saved
                remembered = true
            }
            .onChange(of: store.pendingJoinCode, initial: true) { _, invited in
                guard let invited else { return }
                code = invited
                store.pendingJoinCode = nil
                // Whatever went wrong with the last room is not news about this
                // link, so a fresh invite clears the slate it lands on.
                store.error = nil
                // A known name plus a code is the whole of joining, so do it
                // rather than render a filled-in form and wait to be told
                // twice. The lobby is still here, with the error on it, if the
                // code has expired.
                let known = displayName.trimmed.isEmpty
                    ? PushStore.shared.savedDisplayName?.trimmed ?? ""
                    : displayName.trimmed
                guard !known.isEmpty, !busy else { return }
                displayName = known
                run { try await join() }
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(.secondary)
    }

    private func signIn() async throws {
        let pair = try await API.signIn(email: email.trimmed, password: password)
        // Both halves, through the store: the refresh token is what makes
        // this sign-in survive the app being killed, and a host whose sign-in
        // does not survive comes back to their own room as a guest.
        store.signedIn(pair)
        password = ""
        await loadHostName()
    }

    /// What the server currently thinks this host is called.
    ///
    /// Failure is deliberately silent. Not knowing the name yet is no reason
    /// to put a red line across the lobby — the field is editable either way,
    /// and typing one in is the fix for both cases.
    private func loadHostName() async {
        guard let token = store.accessToken else { return }
        guard let name = try? await API.account(accessToken: token).displayName else { return }
        hostName = name
        savedHostName = name
    }

    private func saveHostName() async throws {
        guard let token = store.accessToken else { return }
        let name = hostName.trimmed
        guard !name.isEmpty, name != savedHostName else { return }
        _ = try await API.setDisplayName(name, accessToken: token)
        savedHostName = name
        // So the push registry can say which phone this is, the same as the
        // guest path does when somebody joins by name.
        PushStore.shared.noteDisplayName(name)
    }

    private func create() async throws {
        guard let token = store.accessToken else { return }
        // Before the room, not after: createRoom snapshots the name onto the
        // participant row, and a rename that lands a moment later would leave
        // the host sitting under the old one for the whole game.
        try await saveHostName()
        // The push token goes out WITH the create, so the server knows which
        // phone the host is on before it sends the invite that must skip it.
        let joined = try await API.createRoom(
            accessToken: token, name: nil, pushToken: PushStore.shared.tokenForJoin,
            rules: rules, deviceSecret: PushStore.shared.secret
        )
        PushStore.shared.adopt(secret: joined.deviceSecret)
        store.enter(joined)
    }

    private func join() async throws {
        let name = displayName.trimmed
        let joined = try await API.joinRoom(
            code: code.trimmed.uppercased(), displayName: name,
            pushToken: PushStore.shared.tokenForJoin, deviceSecret: PushStore.shared.secret,
            // Sent when there is one, which there is for a host. A host who
            // taps their own invite is joining the room they already run, and
            // without this the server cannot tell that and seats them twice.
            accessToken: store.accessToken
        )
        PushStore.shared.adopt(secret: joined.deviceSecret)
        PushStore.shared.noteDisplayName(name)
        remembered = true
        store.enter(joined)
    }

    private func run(_ body: @escaping () async throws -> Void) {
        // Every button in this form commits something, and a commit puts the
        // keyboard away — before the work, so the field is no longer first
        // responder by the time signing in or creating a room redraws the view.
        focus = nil
        busy = true
        store.error = nil
        Task {
            do { try await body() } catch { store.error = API.humanMessage(error) }
            busy = false
        }
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
