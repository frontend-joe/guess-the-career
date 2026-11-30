import Foundation
import Security

/// The host's sign-in, kept across launches.
///
/// The access token lived in a `var` on RoomStore and nowhere else, so it
/// lasted exactly as long as the process. Quit the app, or let iOS kill it in
/// the background, and the host came back signed out — which on its own only
/// means retyping a password. What made it a bug worth a file is the join
/// path: tapping the invite in a push notification auto-joins, and a join with
/// no bearer token is a join by a stranger. The server looks a signed-in
/// person up by `user_id` and a guest up by device, and the host's row has a
/// `user_id`, so it matched nothing. The host took a second seat in their own
/// room, as a player, while their host row sat beside it on the list.
///
/// What is kept is the REFRESH token, not the access token. The access token
/// is good for an hour (ACCESS_TOKEN_TTL in services/auth.ts), so storing it
/// would fix the overnight case and quietly fail the lunchtime one; the
/// refresh token is good for thirty days and buys a new access token on
/// demand. Storing only the short-lived half is the version of this fix that
/// looks like it works.
///
/// The Keychain, for the same two reasons as DeviceSecretStore, plus one of
/// its own:
///
///   - kSecAttrAccessibleAfterFirstUnlock. The refresh runs at launch, and an
///     app relaunched by a notification tap can begin before the first unlock.
///
///   - NOT synchronizable. A refresh token is spent and rotated on every use;
///     two devices sharing one would each invalidate the other's, and the
///     server reads a second presentation of a spent token as a leak and
///     revokes every session the account has.
///
///   - It is a credential for an account, which is the thing the Keychain is
///     actually for. UserDefaults is a plist in the container.
enum SessionStore {
    private static let service = "xyz.guessthelist.auth"
    private static let account = "refresh-token"

    static func load() -> String? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching([
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ] as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String?) {
        guard let token, !token.isEmpty else { return clear() }
        guard let data = token.data(using: .utf8) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        // Update first: SecItemAdd over an existing item is errSecDuplicateItem
        // rather than an overwrite, and a refresh token that failed to be
        // replaced is worse than one that was never stored — the next launch
        // would present the spent one, which the server treats as a leak.
        if SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecSuccess {
            return
        }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = SecItemAdd(item as CFDictionary, nil)
        if status != errSecSuccess {
            // Worth a line and not worth more: the app still works, it just
            // asks for the password again next launch, which is where it was.
            print("auth: could not store refresh token (\(status))")
        }
    }

    static func clear() {
        SecItemDelete([
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ] as CFDictionary)
    }
}
