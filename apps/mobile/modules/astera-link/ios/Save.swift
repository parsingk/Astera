import Foundation
import Photos
import UIKit

/// A video or an image on its way into the person's own (Mobile M3d design §4.4): a file of the app's, which the photo library
/// takes over once it is whole. The library is only added to; nothing of it is read.
final class Save: @unchecked Sendable {
  private let file: URL
  private let name: String
  private let video: Bool
  private let disk: FileHandle
  private let queue = DispatchQueue(label: "run.astera.save")
  private var over = false

  init(folder: URL, id: String, name: String, mime: String) throws {
    self.name = name
    video = mime.hasPrefix("video/")
    let ending = URL(fileURLWithPath: name).pathExtension.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
    file = folder.appendingPathComponent(ending.isEmpty ? id : "\(id).\(ending)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try Data().write(to: file)
    disk = try FileHandle(forUpdating: file)
  }

  /// Asks the person the first time.
  static func allowed(_ done: @escaping @Sendable (Bool) -> Void) {
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { done($0 == .authorized || $0 == .limited) }
  }

  /// False for bytes that are not what they were sent as.
  func put(_ at: Int64, _ base64: String, _ hash: String) throws -> Bool {
    guard let bytes = Data(base64Encoded: base64), sha256(bytes).map({ String(format: "%02x", $0) }).joined() == hash else { return false }
    try queue.sync {
      if over { return }
      try disk.seek(toOffset: UInt64(at))
      try disk.write(contentsOf: bytes)
    }
    return true
  }

  func end(_ done: @escaping @Sendable (Error?) -> Void) {
    shut()
    let (file, name, video) = (file, name, video)
    PHPhotoLibrary.shared().performChanges {
      let how = PHAssetResourceCreationOptions()
      how.originalFilename = name
      how.shouldMoveFile = true
      PHAssetCreationRequest.forAsset().addResource(with: video ? .video : .photo, fileURL: file, options: how)
    } completionHandler: { ok, error in
      done(ok ? nil : error ?? CancellationError())
    }
  }

  func drop() {
    shut()
    try? FileManager.default.removeItem(at: file)
  }

  private func shut() {
    queue.sync {
      if over { return }
      over = true
      try? disk.close()
    }
  }
}
