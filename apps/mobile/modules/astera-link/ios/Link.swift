import Foundation
import Network
import Security

/// One connection to a computer: TLS 1.3 to a pinned key, a line at a time (Mobile M3a design §4). The system's own trust is
/// never asked: a certificate is the computer's by the hash of its public key, or it is not.
final class Link: @unchecked Sendable {
  enum Opened {
    case opened
    case refused(code: String, why: String, denied: Bool)
  }

  // Set before `open`, and told on `queue`
  var onLine: (String) -> Void = { _ in }
  var onEnd: () -> Void = {}
  /// The phone keeps this app from the local network, or has not yet been told by the person: it may still open.
  var onDenied: () -> Void = {}

  /// Everything here happens on it, the connection's own callbacks too.
  private let queue = DispatchQueue(label: "run.astera.link.connection")
  private let connection: NWConnection
  private let pinned: Pinned
  /// Until it is open or refused.
  private var told: ((Opened) -> Void)?
  private var closed = false
  private var denied = false
  private var lines = Lines()

  init(address: String, port: UInt16, pin: String) {
    let pinned = Pinned(pin)
    let tls = NWProtocolTLS.Options()
    let security = tls.securityProtocolOptions
    sec_protocol_options_set_min_tls_protocol_version(security, .TLSv13)
    // A session that is taken up again shows no certificate
    sec_protocol_options_set_tls_resumption_enabled(security, false)
    sec_protocol_options_set_verify_block(security, { _, trust, done in done(pinned.holds(sec_trust_copy_ref(trust).takeRetainedValue())) }, queue)
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    let parameters = NWParameters(tls: tls, tcp: tcp)
    parameters.preferNoProxies = true
    self.pinned = pinned
    connection = NWConnection(host: NWEndpoint.Host(address), port: NWEndpoint.Port(rawValue: port) ?? .any, using: parameters)
  }

  /// Answers once: when the computer has shown the pinned key, or that it will not be. Nothing is sent before.
  func open(_ done: @escaping (Opened) -> Void) {
    queue.async {
      if self.closed { return done(.refused(code: "UNREACHABLE", why: "closed", denied: false)) }
      self.told = done
      // Holds this for as long as the connection is there
      self.connection.stateUpdateHandler = { state in self.changed(state) }
      self.connection.start(queue: self.queue)
      self.queue.asyncAfter(deadline: .now() + Link.connectSeconds) { [weak self] in
        if self?.told != nil { self?.finish("no answer in time") }
      }
    }
  }

  /// From here lines are told, and the end once.
  func start() {
    queue.async { if !self.closed { self.read() } }
  }

  func send(_ line: String) {
    queue.async {
      if self.closed { return }
      // One that fails is followed by the end, which the reader sees
      self.connection.send(content: Data((line + "\n").utf8), completion: .contentProcessed { _ in })
    }
  }

  /// Nothing is told after it.
  func close() {
    queue.async { self.finish("closed", byUs: true) }
  }

  private func changed(_ state: NWConnection.State) {
    switch state {
    case .ready:
      guard let told else { return }
      if !pinned.held { return finish("no key was shown") }
      self.told = nil
      told(.opened)
    case .waiting(let error):
      if pinned.other { return finish("another key") }
      // The system asks the person the first time, and goes on by itself where they allow it
      if connection.currentPath?.unsatisfiedReason == .localNetworkDenied {
        denied = true
        return onDenied()
      }
      finish(error.debugDescription)
    case .failed(let error):
      finish(error.debugDescription)
    case .preparing:
      // The person has let it in, where it waited for that
      denied = false
    case .cancelled:
      connection.stateUpdateHandler = nil
    default:
      break
    }
  }

  private func read() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [self] data, _, complete, error in
      if closed { return }
      if let data, !lines.take(data, { if !closed { onLine($0) } }) { return finish("a line too long") }
      if complete || error != nil { finish("ended") } else { read() }
    }
  }

  private func finish(_ why: String, byUs: Bool = false) {
    if closed { return }
    closed = true
    connection.forceCancel()
    if let told {
      self.told = nil
      told(.refused(code: pinned.other ? "OTHER_COMPUTER" : "UNREACHABLE", why: why, denied: denied))
    } else if !byUs {
      onEnd()
    }
  }

  /// The client waits ten seconds for an address, and gives up on it itself.
  private static let connectSeconds = 10.0
}

/// Whether the computer has shown the key the person paired with. Asked and read on the connection's queue.
private final class Pinned: @unchecked Sendable {
  private let pin: String
  private(set) var held = false
  private(set) var other = false

  init(_ pin: String) { self.pin = pin }

  func holds(_ trust: SecTrust) -> Bool {
    let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate]
    held = chain?.first.flatMap(SecCertificateCopyKey).flatMap(Keys.spki).map { base64url(sha256($0)) == pin } ?? false
    other = !held
    return held
  }
}
