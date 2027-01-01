import AVFoundation
import ExpoModulesCore
import UIKit

/// The phone's sound, which one film has at a time. Both ways wait for the system, so they go one after the other off the main
/// thread, and a film that leaves as another begins does not silence that one.
@MainActor private enum Sound {
  private static let queue = DispatchQueue(label: "astera-link.sound")
  private static var turn = 0

  /// `then` once it is had. Answers what it is given back with.
  static func take(_ then: @escaping @MainActor () -> Void) -> Int {
    turn += 1
    queue.async {
      let session = AVAudioSession.sharedInstance()
      // As every player of films: heard with the ringer off too
      try? session.setCategory(.playback, mode: .moviePlayback)
      try? session.setActive(true)
      DispatchQueue.main.async { then() }
    }
    return turn
  }

  /// The music that was on goes on, but not in the moment between two views of one film.
  static func give(_ mine: Int) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      MainActor.assumeIsolated {
        guard mine == turn else { return }
        queue.async { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
      }
    }
  }
}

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
  private var sound: Int?
  /// The player was told to go on: a stop is one nobody here asked for.
  private var goesOn = false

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

  /// No one tells a view that it is taken away, and a player whose observer is not removed is an error.
  deinit {
    let (player, watch, clock, end, sound) = (self.player, self.watch, self.clock, self.end, self.sound)
    DispatchQueue.main.async { FilmView.free(player, watch, clock, end, sound) }
  }

  private static func free(_ player: AVPlayer?, _ watch: [NSKeyValueObservation], _ clock: Any?, _ end: NSObjectProtocol?, _ sound: Int?) {
    watch.forEach { $0.invalidate() }
    if let clock { player?.removeTimeObserver(clock) }
    if let end { NotificationCenter.default.removeObserver(end) }
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    if let sound { Sound.give(sound) }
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
      MainActor.assumeIsolated { if self?.ready == true { self?.onAt(["ms": FilmView.ms(at)]) } }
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
    FilmView.free(player, watch, clock, end, sound)
    watch = []
    clock = nil
    end = nil
    sound = nil
    goesOn = false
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
    paced()
    onReady(["durationMs": FilmView.ms(item.duration), "width": Int(size.width), "height": Int(size.height)])
    if begins > 0 { seek(begins) }
    if playing { go() }
  }

  private func paced() {
    guard let item = player?.currentItem, item.duration.isNumeric else { return }
    film?.plays(waits ? nil : item.duration.seconds)
  }

  /// A call or pulled out earphones stop it, and no one else tells of that.
  private func goes(_ p: AVPlayer) {
    guard p === player, ready else { return }
    let on = playing && p.timeControlStatus == .waitingToPlayAtSpecifiedRate
    if on != waits {
      waits = on
      paced()
      onWait(["on": on])
    }
    if playing && goesOn && !ended && p.timeControlStatus == .paused {
      playing = false
      onStop()
    }
  }

  private func go() {
    if ended { seek(0) }
    let p = player
    sound = Sound.take { [weak self] in
      guard let self, self.playing, self.player === p else { return }
      self.goesOn = true
      p?.play()
    }
  }

  private func rest() {
    goesOn = false
    player?.pause()
    if let sound { Sound.give(sound) }
    sound = nil
  }

  /// One that is not known is none: it cannot be made a number.
  private static func ms(_ t: CMTime) -> Int { t.isNumeric ? Int(t.seconds * 1000) : 0 }

  private func fails(_ why: String) {
    leave()
    onFail(["why": why])
  }
}
