import Foundation
import Network

/// What the phone is on now, and each change of it: another network, or another address on the same one.
final class NetworkWatch: @unchecked Sendable {
  private let monitor = NWPathMonitor()
  private let queue = DispatchQueue(label: "run.astera.link.network")
  /// The network and this phone's addresses on it, as last told.
  private var last: String?

  /// `first`: what there is at the start. The system does not know it at once, so whoever asked before that heard of none.
  func start(_ tell: @escaping (_ kind: String, _ first: Bool) -> Void) {
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      let kind = NetworkWatch.kindOf(path)
      let now = kind == "none" ? kind : "\(kind) \(path.availableInterfaces.map(\.name)) \(NetworkWatch.addresses())"
      let before = last
      last = now
      if before != now { tell(kind, before == nil) }
    }
    monitor.start(queue: queue)
  }
  func stop() { monitor.cancel() }
  func kind() -> String { NetworkWatch.kindOf(monitor.currentPath) }

  private static func kindOf(_ path: NWPath) -> String {
    if path.status != .satisfied { return "none" }
    // A VPN is a virtual network, which Apple files under the rest
    if path.usesInterfaceType(.other) { return "vpn" }
    if path.usesInterfaceType(.wifi) { return "wifi" }
    if path.usesInterfaceType(.cellular) { return "mobile" }
    return "other"
  }

  /// This phone's own, but for those every interface makes up for itself.
  private static func addresses() -> [String] {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0, let head = first else { return [] }
    defer { freeifaddrs(head) }
    var all: Set<String> = []
    for at in sequence(first: head, next: { $0.pointee.ifa_next }) {
      guard let address = at.pointee.ifa_addr, [AF_INET, AF_INET6].contains(Int32(address.pointee.sa_family)) else { continue }
      var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      guard getnameinfo(address, socklen_t(address.pointee.sa_len), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
      all.insert(String(cString: name))
    }
    return all.filter { !$0.hasPrefix("fe80") && $0 != "127.0.0.1" && $0 != "::1" }.sorted()
  }
}
