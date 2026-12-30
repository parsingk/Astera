import CryptoKit
import Foundation

func sha256(_ bytes: Data) -> Data { Data(SHA256.hash(data: bytes)) }

func base64url(_ bytes: Data) -> String {
  bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

struct NoBase64: Error {}

/// The text of UTF-8 in parts of base64. A letter may be cut between two of them.
func textOf(_ parts: [String]) throws -> String {
  var all = Data()
  for part in parts {
    guard let bytes = Data(base64Encoded: part) else { throw NoBase64() }
    all.append(bytes)
  }
  return String(decoding: all, as: UTF8.self)
}
