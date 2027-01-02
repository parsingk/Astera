import Foundation

/// Cuts what comes in into lines. Bytes, not text, are held until a line is whole: a letter may be cut between two reads.
struct Lines {
  /// The protocol's longest line (src/core/remote/frames.ts): a longer answer comes in pieces.
  static let longest = 1 << 20
  private var held = Data()

  /// False where a line is longer than any of the protocol.
  mutating func take(_ piece: Data, _ tell: (String) -> Void) -> Bool {
    var rest = piece[...]
    while let end = rest.firstIndex(of: 0x0A) {
      held.append(rest[..<end])
      if !held.isEmpty { tell(String(decoding: held, as: UTF8.self)) }
      held.removeAll(keepingCapacity: true)
      rest = rest[(end + 1)...]
    }
    held.append(rest)
    return held.count <= Lines.longest
  }
}
