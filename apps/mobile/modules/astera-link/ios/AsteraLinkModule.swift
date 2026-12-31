import ExpoModulesCore
import UIKit

/// What the client's Platform needs of an iPhone (Mobile M3a design §4). `src/platform.ts` is the other half, and the Kotlin
/// module beside this one does the same on Android.
public class AsteraLinkModule: Module {
  /// Everything below that changes is only touched here.
  private let queue = DispatchQueue(label: "run.astera.link")
  private var links: [String: Link] = [:]
  /// The addresses the phone kept this app from when they were last tried.
  private var deniedAt: Set<String> = []
  private var name = "iPhone"
  private let stay = Stay()
  private let cover = Cover()
  private let store = Store()
  private let network = NetworkWatch()
  private var films: [String: Film] = [:]
  private let filmFolder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("films")

  public func definition() -> ModuleDefinition {
    Name("AsteraLink")
    Events("line", "end", "network", "denied", "need")

    OnCreate {
      self.network.start { [weak self] kind, first in self?.sendEvent("network", ["kind": kind, "first": first]) }
      DispatchQueue.main.async {
        let name = UIDevice.current.name
        self.queue.async { self.name = name }
      }
      // Of an app that was stopped while it had them open
      try? FileManager.default.removeItem(at: self.filmFolder)
    }
    OnDestroy {
      self.network.stop()
      self.queue.sync {
        self.links.values.forEach { $0.close() }
        self.links = [:]
        self.films.values.forEach { _ = $0.close() }
        self.films = [:]
      }
      DispatchQueue.main.async {
        self.stay.end()
        self.cover.set(false)
      }
    }
    // An app off screen is stopped within seconds, and its connections with it, which the computer would learn only later. The
    // client closes them itself after a while: until then the system is asked to wait
    OnAppEntersBackground {
      DispatchQueue.main.async { if self.queue.sync(execute: { !self.links.isEmpty }) { self.stay.begin() } }
    }
    OnAppEntersForeground {
      DispatchQueue.main.async { self.stay.end() }
    }

    AsyncFunction("connect") { (id: String, address: String, port: Int, pin: String, promise: Promise) in
      let link = Link(address: address, port: UInt16(clamping: port), pin: pin)
      link.onLine = { [weak self] text in self?.sendEvent("line", ["id": id, "text": text]) }
      link.onEnd = { [weak self] in
        guard let self else { return }
        queue.async { self.drop(id) }
        sendEvent("end", ["id": id])
      }
      link.onDenied = { [weak self] in
        guard let self else { return }
        queue.async { self.denied(address, true) }
      }
      self.queue.sync { self.links[id] = link }
      link.open { [weak self] result in
        guard let self else { return }
        switch result {
        case .opened:
          queue.async { self.denied(address, false) }
          promise.resolve(nil)
        case .refused(let code, let why, let wasDenied):
          queue.async {
            self.denied(address, wasDenied)
            self.drop(id)
          }
          promise.reject(code, why)
        }
      }
    }
    // Lines are read from here, once somebody listens
    Function("start") { (id: String) -> Void in self.link(id)?.start() }
    Function("send") { (id: String, line: String) -> Void in self.link(id)?.send(line) }
    Function("close") { (id: String) -> Void in
      self.link(id)?.close()
      self.queue.async { self.drop(id) }
    }

    AsyncFunction("makeKey") { (id: String) -> String in try Keys.make(id) }
    AsyncFunction("sign") { (id: String, text: String) -> String in try Keys.sign(id, text) }
    AsyncFunction("dropKey") { (id: String) in try Keys.drop(id) }

    AsyncFunction("read") { (name: String) -> String? in try self.store.read(name) }
    AsyncFunction("write") { (name: String, text: String) in try self.store.write(name, text) }
    AsyncFunction("drop") { (name: String) in try self.store.drop(name) }

    // React Native's own timers stand still while the app is off screen, where the client still has a connection to close
    AsyncFunction("wait") { (ms: Double, promise: Promise) in
      self.queue.asyncAfter(deadline: .now() + ms / 1000) { promise.resolve(nil) }
    }

    AsyncFunction("sha256") { (text: String) -> [Int] in sha256(Data(text.utf8)).map { Int($0) } }
    AsyncFunction("join") { (parts: [String]) -> String in try textOf(parts) }
    Function("newId") { () -> String in UUID().uuidString.lowercased() }
    Function("network") { () -> String in self.network.kind() }
    Function("denied") { () -> Bool in self.queue.sync { !self.deniedAt.isEmpty } }
    // Since iOS 16 "iPhone" or "iPad": the name a person gave it is kept from apps
    Function("phoneName") { () -> String in self.queue.sync { self.name } }

    Function("lockable") { () -> Bool in Lock.isThere() }
    AsyncFunction("unlock") { (title: String, cancel: String, promise: Promise) in
      DispatchQueue.main.async {
        self.cover.asks = true
        Lock.ask(title, cancel) { ok in
          DispatchQueue.main.async { self.cover.asks = false }
          promise.resolve(ok)
        }
      }
    }
    Function("cover") { (on: Bool) -> Void in DispatchQueue.main.async { self.cover.set(on) } }
    Function("uncover") { () -> Void in DispatchQueue.main.async { self.cover.lift() } }

    AsyncFunction("filmOpen") { (id: String, size: Double, name: String, promise: Promise) in
      do {
        try FileManager.default.createDirectory(at: self.filmFolder, withIntermediateDirectories: true)
        let room = try self.filmFolder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage ?? 0
        if Double(room) < size + AsteraLinkModule.spare { return promise.reject("NO_ROOM", "\(Int64(size)) bytes do not fit") }
        let ending = URL(fileURLWithPath: name).pathExtension.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        let file = self.filmFolder.appendingPathComponent(ending.isEmpty ? id : "\(id).\(ending)")
        let film = try Film(file: file, size: Int64(size)) { [weak self] offset, length in
          self?.sendEvent("need", ["id": id, "offset": Double(offset), "length": length])
        }
        self.queue.sync { self.films[id] = film }
        promise.resolve(file.path)
      } catch {
        promise.reject("FILM", "\(error)")
      }
    }
    AsyncFunction("filmPut") { (id: String, offset: Double, base64: String, sha256: String) -> Bool in
      try self.film(id)?.put(Int64(offset), base64, sha256) ?? true
    }
    AsyncFunction("filmFirst") { (id: String, promise: Promise) in
      guard let film = self.film(id) else { return promise.resolve(nil) }
      film.first { promise.resolve($0) }
    }
    AsyncFunction("filmClose") { (id: String) -> Bool in
      self.queue.sync { self.films.removeValue(forKey: id) }?.close() ?? true
    }
    View(FilmView.self) {
      Events("onReady", "onAt", "onWait", "onStop", "onEnd", "onFail")
      Prop("film") { (view: FilmView, id: String) in view.show(self.film(id)) }
      Prop("playing") { (view: FilmView, on: Bool) in view.playing = on }
      Prop("at") { (view: FilmView, ms: Double) in view.begins = ms }
      AsyncFunction("seek") { (view: FilmView, ms: Double) in view.seek(ms) }
    }
  }

  /// What is left to the phone beside a film.
  private static let spare = 200.0 * 1024 * 1024

  private func link(_ id: String) -> Link? { queue.sync { links[id] } }
  private func film(_ id: String) -> Film? { queue.sync { films[id] } }

  private func drop(_ id: String) {
    links[id] = nil
    if links.isEmpty { DispatchQueue.main.async { self.stay.end() } }
  }

  private func denied(_ address: String, _ kept: Bool) {
    let before = deniedAt.isEmpty
    if kept { deniedAt.insert(address) } else { deniedAt.remove(address) }
    if deniedAt.isEmpty != before { sendEvent("denied") }
  }
}

/// Asks the system to let the app run on for a while off screen.
@MainActor private final class Stay {
  private var task = UIBackgroundTaskIdentifier.invalid
  nonisolated init() {}

  func begin() {
    if task != .invalid { return }
    // Its time may run out first, and it has to be given back before that returns
    task = UIApplication.shared.beginBackgroundTask(withName: "astera-link") { [weak self] in self?.end() }
  }

  func end() {
    if task == .invalid { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}
