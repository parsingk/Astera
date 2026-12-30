import Foundation
import Security

/// This phone's keys, one for each computer: made in the Secure Enclave, where they sign and cannot be read out. The simulator
/// has none, and keeps them in its Keychain.
enum Keys {
  struct Refused: Error, CustomStringConvertible {
    let description: String
    init(_ what: String, _ why: Unmanaged<CFError>? = nil) {
      description = why.map { "\(what): \($0.takeRetainedValue())" } ?? what
    }
  }

  private static func named(_ id: String) -> [CFString: Any] {
    [kSecClass: kSecClassKey, kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrApplicationTag: Data("astera-phone:\(id)".utf8)]
  }

  /// A new P-256 key; its public half as SPKI DER.
  static func make(_ id: String) throws -> String {
    // The Keychain would hold both, and sign with either
    try drop(id)
    var why: Unmanaged<CFError>?
    var kept: [CFString: Any] = [kSecAttrIsPermanent: true, kSecAttrApplicationTag: Data("astera-phone:\(id)".utf8)]
    var attributes: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256]
    #if targetEnvironment(simulator)
      kept[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    #else
      guard let access = SecAccessControlCreateWithFlags(kCFAllocatorDefault, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, &why) else { throw Refused("no access control", why) }
      kept[kSecAttrAccessControl] = access
      attributes[kSecAttrTokenID] = kSecAttrTokenIDSecureEnclave
    #endif
    attributes[kSecPrivateKeyAttrs] = kept
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &why) else { throw Refused("no key was made", why) }
    guard let open = SecKeyCopyPublicKey(key), let shown = spki(open) else { throw Refused("the key shows no public half") }
    return base64url(shown)
  }

  static func sign(_ id: String, _ text: String) throws -> String {
    var query = named(id)
    query[kSecReturnRef] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    guard status == errSecSuccess, let found else { throw Refused("this phone has no such key (\(status))") }
    var why: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(found as! SecKey, .ecdsaSignatureMessageX962SHA256, Data(text.utf8) as CFData, &why) else { throw Refused("it did not sign", why) }
    return base64url(signature as Data)
  }

  /// One that is not there is dropped as well.
  static func drop(_ id: String) throws {
    let status = SecItemDelete(named(id) as CFDictionary)
    if status != errSecSuccess && status != errSecItemNotFound { throw Refused("the key was not dropped (\(status))") }
  }

  /// SPKI DER of a P-256 key: Apple gives the point alone, and what stands before it is the same for every such key. Another
  /// kind of key comes out as none of ours.
  static func spki(_ key: SecKey) -> Data? {
    guard let point = SecKeyCopyExternalRepresentation(key, nil) as Data? else { return nil }
    return Data(p256) + point
  }
  static let p256: [UInt8] = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00]
}
