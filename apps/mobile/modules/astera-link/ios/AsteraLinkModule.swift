import ExpoModulesCore
import Photos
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
  private var saves: [String: Save] = [:]
  private let saveFolder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("saves")

  public func definition() -> ModuleDefinition {
    Name("AsteraLink")
    Events("line", "end", "network", "denied", "need", "look", "settings")

    OnCreate {
      self.network.start { [weak self] kind, first in self?.sendEvent("network", ["kind": kind, "first": first]) }
      DispatchQueue.main.async {
        let name = UIDevice.current.name
        self.queue.async { self.name = name }
        self.lookAtSettings()
      }
      Wake.shared.hear { [weak self] in self?.sendEvent("look") }
      Notices.shared.hear { [weak self] in self?.sendEvent("settings") }
      // Of an app that was stopped while it had them open
      try? FileManager.default.removeItem(at: self.filmFolder)
      try? FileManager.default.removeItem(at: self.saveFolder)
    }
    OnDestroy {
      self.network.stop()
      Wake.shared.hear(nil)
      Notices.shared.hear(nil)
      self.queue.sync {
        self.links.values.forEach { $0.close() }
        self.links = [:]
        self.films.values.forEach { _ = $0.close() }
        self.films = [:]
        self.saves.values.forEach { $0.drop() }
        self.saves = [:]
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
      DispatchQueue.main.async {
        self.stay.end()
        self.lookAtSettings()
      }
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
        if try !AsteraLinkModule.fits(size) { return promise.reject("NO_ROOM", "\(Int64(size)) bytes do not fit") }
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

    AsyncFunction("saveStart") { (id: String, name: String, mime: String, size: Double, promise: Promise) in
      Save.allowed { ok in
        guard ok else { return promise.reject("NOT_ALLOWED", "the person does not let the app add to their pictures") }
        do {
          if try !AsteraLinkModule.fits(size) { return promise.reject("NO_ROOM", "\(Int64(size)) bytes do not fit") }
          let save = try Save(folder: self.saveFolder, id: id, name: name, mime: mime)
          self.queue.sync { self.saves[id] = save }
          self.awake()
          promise.resolve(nil)
        } catch {
          promise.reject("SAVE", "\(error)")
        }
      }
    }
    AsyncFunction("savePut") { (id: String, offset: Double, base64: String, sha256: String) -> Bool in
      try self.save(id)?.put(Int64(offset), base64, sha256) ?? true
    }
    AsyncFunction("saveEnd") { (id: String, promise: Promise) in
      guard let save = self.save(id) else { return promise.resolve(nil) }
      save.end { error in
        if let error {
          let format = (error as? PHPhotosError)?.code == .invalidResource
          return promise.reject(format ? "FORMAT" : "SAVE", "\(error)")
        }
        self.queue.sync { self.saves[id] = nil }
        self.awake()
        promise.resolve(nil)
      }
    }
    AsyncFunction("saveDrop") { (id: String) in
      self.queue.sync { self.saves.removeValue(forKey: id) }?.drop()
      self.awake()
    }

    Function("noticeState") { () -> String in Notices.shared.state() }
    AsyncFunction("noticeAsk") { (promise: Promise) in Notices.shared.ask { promise.resolve($0) } }
    Function("noticeSettings") { () -> Void in Notices.shared.settings() }
    Function("noticeShow") { (n: Notice) -> Void in Notices.shared.show(n) }
    Function("noticeDrop") { (keys: [String]) -> Void in Notices.shared.drop(keys) }
    Function("noticeKeys") { () -> [String] in Notices.shared.keys() }

    Function("look") { (on: Bool) -> Void in Wake.shared.want(on) }
    Function("looking") { () -> String? in Wake.shared.looking() }
    Function("looked") { (id: String) -> Void in Wake.shared.done(id) }
    Function("wakes") { () -> String in Wake.shared.wakes() }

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

  /// The person changes these outside the app.
  @MainActor private func lookAtSettings() {
    Notices.shared.look()
    Wake.shared.read { [weak self] in self?.sendEvent("settings") }
  }

  private func link(_ id: String) -> Link? { queue.sync { links[id] } }
  private func film(_ id: String) -> Film? { queue.sync { films[id] } }
  private func save(_ id: String) -> Save? { queue.sync { saves[id] } }

  private static func fits(_ size: Double) throws -> Bool {
    let home = URL(fileURLWithPath: NSHomeDirectory())
    let room = try home.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage ?? 0
    return Double(room) >= size + spare
  }

  /// A phone nobody touches goes dark in half a minute, and the app is off the screen then.
  private func awake() {
    DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = self.queue.sync { !self.saves.isEmpty } }
  }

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
