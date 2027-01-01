import AVFoundation
import UIKit
import UniformTypeIdentifiers

/// One of the computer's files on its way here (Mobile M3d design §4.2): as large as there from the start, with holes that its
/// readers wait at. `need` is told where they are, each stretch once.
final class Film: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
  private static let stretch: Int64 = 1 << 19
  /// A player asks for all there is, and calls it off only tens of megabytes ahead of where it stands: a short film would be
  /// read whole for a look at its beginning. So a reader gets a stretch in this many seconds, and after the first ones no more
  /// than twice what it plays meanwhile.
  private static let pace = 0.03
  private static let first: Int64 = 8 * stretch
  private let file: URL
  private let size: Int64
  private let need: (Int64, Int) -> Void
  private let disk: FileHandle
  /// Everything below that changes is only touched here.
  private let queue = DispatchQueue(label: "run.astera.film")
  /// What is here, in order. None touches another.
  private var here: [Range<Int64>] = []
  private var told: [Int64] = []
  /// `at`: when it was last given any, and how much.
  private var waiting: [(request: AVAssetResourceLoadingRequest, at: DispatchTime, had: Int64)] = []
  private var ticks: DispatchTime?
  private var lasts: Double?
  private var over = false

  init(file: URL, size: Int64, need: @escaping (Int64, Int) -> Void) throws {
    self.file = file
    self.size = size
    self.need = need
    try Data().write(to: file)
    disk = try FileHandle(forUpdating: file)
    try disk.truncate(atOffset: UInt64(size))
  }

  /// False for bytes that are not what they were sent as.
  func put(_ at: Int64, _ base64: String, _ hash: String) throws -> Bool {
    guard let bytes = Data(base64Encoded: base64), sha256(bytes).map({ String(format: "%02x", $0) }).joined() == hash else { return false }
    try queue.sync {
      if over { return }
      try disk.seek(toOffset: UInt64(at))
      try disk.write(contentsOf: bytes)
      add(at..<at + Int64(bytes.count))
      serve()
    }
    return true
  }

  /// How many seconds it plays for, once its player knows; nil while that one stands and waits, and gets what there is.
  func plays(_ seconds: Double?) {
    queue.async {
      self.lasts = seconds
      self.serve()
    }
  }

  func close() -> Bool {
    queue.sync {
      if !over {
        over = true
        try? disk.close()
        waiting.forEach { $0.request.finishLoading(with: CancellationError()) }
        waiting = []
      }
      try? FileManager.default.removeItem(at: file)
      return !FileManager.default.fileExists(atPath: file.path)
    }
  }

  /// What a player reads it through: an address only this film answers.
  func asset() -> AVURLAsset {
    let asset = AVURLAsset(url: URL(string: "astera-film://film/\(file.lastPathComponent)")!)
    asset.resourceLoader.setDelegate(self, queue: queue)
    return asset
  }

  /// A picture of its beginning, as a JPEG no wider than a phone; nil where there is none.
  func first(_ done: @escaping (String?) -> Void) {
    let look = AVAssetImageGenerator(asset: asset())
    look.appliesPreferredTrackTransform = true
    look.maximumSize = CGSize(width: 1080, height: 1080)
    look.generateCGImagesAsynchronously(forTimes: [NSValue(time: .zero)]) { _, picture, _, _, _ in
      // Held until here: nothing else holds what makes it
      withExtendedLifetime(look) {
        done(picture.flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.8) }.map { "data:image/jpeg;base64," + $0.base64EncodedString() })
      }
    }
  }

  func resourceLoader(_ loader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
    if over { return false }
    if let about = request.contentInformationRequest {
      about.contentType = (UTType(filenameExtension: file.pathExtension) ?? .mpeg4Movie).identifier
      about.contentLength = size
      about.isByteRangeAccessSupported = true
    }
    waiting.append((request, .now(), 0))
    serve()
    return true
  }

  func resourceLoader(_ loader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
    waiting.removeAll { $0.request === request }
  }

  /// Gives every reader what there is for it by now.
  private func serve() {
    waiting = waiting.compactMap { request, last, before in
      guard let wants = request.dataRequest else {
        request.finishLoading()
        return nil
      }
      var (last, had) = (last, before)
      let end = wants.requestsAllDataToEndOfResource ? size : min(size, wants.requestedOffset + Int64(wants.requestedLength))
      while wants.currentOffset < end {
        // It has enough: the word of it comes only after this
        if request.isCancelled { return nil }
        let at = wants.currentOffset
        tell(at, Int(min(end - at, Film.stretch)))
        let to = min(until(at), end, at + Film.stretch)
        let next = last + (wants.requestsAllDataToEndOfResource ? pace(had, after: at - wants.requestedOffset) : 0)
        if next > .now() {
          tick(next)
          return (request, last, had)
        }
        guard to > at, let bytes = read(at..<to) else { return (request, last, had) }
        wants.respond(with: bytes)
        (last, had) = (.now(), to - at)
      }
      request.finishLoading()
      return nil
    }
  }

  /// How long so much has to do for, for a reader that had `after` by then.
  private func pace(_ had: Int64, after: Int64) -> Double {
    let plays = after > Film.first ? (lasts ?? 0) * Double(Film.stretch) / Double(size) : 0
    return max(Film.pace, plays / 2) * Double(had) / Double(Film.stretch)
  }

  private func tick(_ at: DispatchTime) {
    if let ticks, ticks <= at { return }
    ticks = at
    queue.asyncAfter(deadline: at) { [weak self] in
      guard let self else { return }
      if ticks == at { ticks = nil }
      serve()
    }
  }

  private func read(_ r: Range<Int64>) -> Data? {
    try? disk.seek(toOffset: UInt64(r.lowerBound))
    return try? disk.read(upToCount: Int(r.upperBound - r.lowerBound))
  }

  private func until(_ at: Int64) -> Int64 { here.first { $0.contains(at) }?.upperBound ?? at }

  private func add(_ r: Range<Int64>) {
    let near = here.filter { $0.lowerBound <= r.upperBound && $0.upperBound >= r.lowerBound }
    let one = near.reduce(r) { min($0.lowerBound, $1.lowerBound)..<max($0.upperBound, $1.upperBound) }
    here = (here.filter { !near.contains($0) } + [one]).sorted { $0.lowerBound < $1.lowerBound }
  }

  /// A film's sound and pictures are read in turn, a little apart.
  private func tell(_ at: Int64, _ length: Int) {
    let stretch = at / Film.stretch
    if told.contains(stretch) { return }
    told = [stretch] + told.prefix(3)
    need(at, length)
  }
}
