import CryptoKit
import Foundation

func sha256(_ bytes: Data) -> Data { Data(SHA256.hash(data: bytes)) }

func base64url(_ bytes: Data) -> String {
  bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}
