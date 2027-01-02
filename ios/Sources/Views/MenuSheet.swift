import SwiftUI
import UIKit

/// The burger menu: which game is on screen, and what this phone is told about.
struct MenuSheet: View {
    @Environment(RoomStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("Your games") {
                    RoomRows(onOpened: { dismiss() })
                    Button {
                        dismiss()
                        store.putDownRoom()
                    } label: {
                        Label("Start or join another", systemImage: "plus")
                    }
                }
                Section {
                    NavigationLink { NotificationSettingsView() } label: {
                        Label("Notifications", systemImage: "bell")
                    }
                }
                if let error = store.error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Menu")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { SheetCloseButton { dismiss() } }
            }
            .task { await store.loadRooms() }
            .refreshable { await store.loadRooms() }
        }
        .tint(.white)
    }
}

/// Every game this person is in. Tapping one puts it on screen; none of them
/// is left by looking at another.
struct RoomRows: View {
    @Environment(RoomStore.self) private var store
    var onOpened: () -> Void = {}

    @State private var opening: String?

    var body: some View {
        ForEach(store.rooms) { room in
            let current = room.code == store.seat?.code
            Button {
                guard !current else { return onOpened() }
                opening = room.code
                Task {
                    if await store.open(room.seat) { onOpened() }
                    opening = nil
                }
            } label: {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(room.title).foregroundStyle(.white).lineLimit(1)
                        Text(detail(room)).font(.caption).foregroundStyle(Color(.secondaryLabel)).lineLimit(2)
                    }
                    Spacer(minLength: 8)
                    if opening == room.code {
                        ProgressView()
                    } else if room.yourTurn {
                        Text("Your turn")
                            .font(.body(12, weight: .bold))
                            .foregroundStyle(.black)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(BoardStyle.green.top, in: Capsule())
                    }
                    if current {
                        Image(systemName: "checkmark")
                            .foregroundStyle(BoardStyle.green.top)
                            .accessibilityHidden(true)
                    }
                }
            }
            .disabled(opening != nil)
            .accessibilityAddTraits(current ? .isSelected : [])
        }
    }

    private func detail(_ room: RoomSummary) -> String {
        let role = room.isHost ? "Hosting" : "Playing"
        guard let title = room.roundTitle else { return "\(role) \u{00B7} No round yet" }
        return "\(role) \u{00B7} \(title)"
    }
}

/// Which notifications this phone gets, one switch a kind.
struct NotificationSettingsView: View {
    @Environment(\.scenePhase) private var scenePhase

    @State private var settings: PushSettings?
    @State private var allowed = true
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        Form {
            if !allowed {
                Section {
                    Button("Turn on in Settings") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                } footer: {
                    Text("Notifications are off for Tenable on this iPhone, so nothing below will arrive.")
                }
            }
            if let settings {
                Section {
                    Toggle("Allow notifications", isOn: Binding(
                        get: { !settings.muted },
                        set: { on in
                            self.settings?.muted = !on
                            save { try await API.pushSettings(secret: $0, muted: !on) }
                        }
                    ))
                }
                Section("Tell me about") {
                    ForEach(settings.groups) { group in
                        Toggle(isOn: Binding(
                            get: { group.on },
                            set: { on in
                                if let i = self.settings?.groups.firstIndex(where: { $0.key == group.key }) {
                                    self.settings?.groups[i].on = on
                                }
                                save { try await API.pushSettings(secret: $0, group: group.key, on: on) }
                            }
                        )) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(group.label)
                                Text(group.detail).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                .disabled(settings.muted)
            } else if loading {
                ProgressView().frame(maxWidth: .infinity)
            } else if error == nil {
                Text("Start or join a game with notifications on, and you can choose what you hear about here.")
                    .foregroundStyle(.secondary)
            }
            if let error { Text(error).foregroundStyle(.red) }
        }
        .tint(BoardStyle.green.bottom)
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        // Again on coming back, because the trip to Settings is the one thing
        // here that happens somewhere else.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await load()
        }
    }

    private func load() async {
        allowed = await PushStore.shared.isAuthorized()
        error = nil
        if let secret = PushStore.shared.secret {
            do { settings = try await API.pushSettings(secret: secret) } catch { self.error = API.humanMessage(error) }
        }
        loading = false
    }

    /// The switch has already moved. What comes back is the truth, and if
    /// nothing does, the switch goes back to what the server last said.
    private func save(_ change: @escaping (String) async throws -> PushSettings) {
        guard let secret = PushStore.shared.secret else { return }
        error = nil
        Task {
            do {
                settings = try await change(secret)
            } catch {
                let words = API.humanMessage(error)
                if let now = try? await API.pushSettings(secret: secret) { settings = now }
                self.error = words
            }
        }
    }
}
