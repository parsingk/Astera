import AVFoundation
import ExpoModulesCore
import UIKit

/// Plays an open film, fitted into itself. The bytes it waits for are the film's to get. All of it on the main thread.
final class FilmView: ExpoView {
  let onReady = EventDispatcher()
  let onAt = EventDispatcher()
  let onWait = EventDispatcher()
  let onStop = EventDispatcher()
  let onEnd = EventDispatcher()
  let onFail = EventDispatcher()

  private let screen = AVPlayerLayer()
  private var film: Film?
  private var player: AVPlayer?
  private var ready = false
  private var ended = false
  private var waits = false
  private var watch: [NSKeyValueObservation] = []
  private var clock: Any?
  private var end: NSObjectProtocol?

  var begins = 0.0
  var playing = false {
    didSet {
      if playing == oldValue || !ready { return }
      if playing { go() } else { rest() }
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    screen.videoGravity = .resizeAspect
    layer.addSublayer(screen)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // Not drawn out to its new size over a quarter of a second
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    screen.frame = bounds
    CATransaction.commit()
  }

  func show(_ next: Film?) {
    if next === film { return }
    leave()
    guard let next else { return }
    film = next
    let item = AVPlayerItem(asset: next.asset())
    let p = AVPlayer(playerItem: item)
    player = p
    screen.player = p
    watch = [
      item.observe(\.status) { [weak self] item, _ in
        DispatchQueue.main.async { [weak self] in self?.became(item) }
      },
      p.observe(\.timeControlStatus) { [weak self] p, _ in
        DispatchQueue.main.async { [weak self] in self?.goes(p) }
      }
    ]
    clock = p.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] at in
      MainActor.assumeIsolated { if self?.ready == true { self?.onAt(["ms": Int(at.seconds * 1000)]) } }
    }
    end = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.ended = true
        self?.onEnd()
      }
    }
  }

  func seek(_ ms: Double) {
    begins = ms
    ended = false
    if ready { player?.seek(to: CMTime(value: Int64(ms), timescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero) }
  }

  func leave() {
    watch.forEach { $0.invalidate() }
    watch = []
    if let clock { player?.removeTimeObserver(clock) }
    if let end { NotificationCenter.default.removeObserver(end) }
    clock = nil
    end = nil
    if ready { rest() }
    player?.replaceCurrentItem(with: nil)
    screen.player = nil
    player = nil
    film = nil
    ready = false
    ended = false
    waits = false
  }

  private func became(_ item: AVPlayerItem) {
    guard player?.currentItem === item else { return }
    if item.status == .failed { return fails(ready ? "broken" : "format") }
    if item.status != .readyToPlay || ready { return }
    let size = item.presentationSize
    // Its sound may be known where its pictures are not
    if size.width == 0 { return fails("format") }
    ready = true
    onReady(["durationMs": Int(item.duration.seconds * 1000), "width": Int(size.width), "height": Int(size.height)])
    if begins > 0 { seek(begins) }
    if playing { go() }
  }

  /// A call or pulled out earphones stop it, and no one else tells of that.
  private func goes(_ p: AVPlayer) {
    guard p === player, ready else { return }
    let on = playing && p.timeControlStatus == .waitingToPlayAtSpecifiedRate
    if on != waits {
      waits = on
      onWait(["on": on])
    }
    if playing && !ended && p.timeControlStatus == .paused {
      playing = false
      onStop()
    }
  }

  private func go() {
    if ended { seek(0) }
    let session = AVAudioSession.sharedInstance()
    // As every player of films: heard with the ringer off too
    try? session.setCategory(.playback, mode: .moviePlayback)
    try? session.setActive(true)
    player?.play()
  }

  private func rest() {
    player?.pause()
    DispatchQueue.global().async { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
  }

  private func fails(_ why: String) {
    leave()
    onFail(["why": why])
  }
}
