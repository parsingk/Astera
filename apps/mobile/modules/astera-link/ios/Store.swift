import Foundation

/// The app's few records, each a file only this app reads. In a folder that is left out of a backup, for the keys that go with
/// them are of this phone alone.
final class Store {
  private let folder: URL

  init() {
    var at = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("records", isDirectory: true)
    try? FileManager.default.createDirectory(at: at, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? at.setResourceValues(values)
    folder = at
  }

  /// A record's name may hold what a file's may not.
  private func file(_ name: String) -> URL { folder.appendingPathComponent(sha256(Data(name.utf8)).map { String(format: "%02x", $0) }.joined()) }

  func read(_ name: String) throws -> String? {
    do {
      return String(decoding: try Data(contentsOf: file(name)), as: UTF8.self)
    } catch CocoaError.fileReadNoSuchFile {
      return nil
    }
  }

  /// The old one stays until the new one is whole.
  func write(_ name: String, _ text: String) throws {
    try Data(text.utf8).write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  func drop(_ name: String) throws {
    do {
      try FileManager.default.removeItem(at: file(name))
    } catch CocoaError.fileNoSuchFile {
      // It is gone
    }
  }
}
