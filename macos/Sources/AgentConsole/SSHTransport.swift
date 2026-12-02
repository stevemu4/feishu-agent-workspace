import Foundation
import Darwin

enum SSHFailure: Error, LocalizedError {
 case disconnected, authentication, hostKey, hostKeyRecord, bridge, timeout, cancelled, protocolError, busy
 var errorDescription: String? { switch self {
 case .authentication: return "JumpServer 登录未通过；临时凭据使用后或过期后需重新获取。"
 case .hostKey: return "JumpServer 主机指纹与已核验记录不一致，连接已停止。"
 case .hostKeyRecord: return "无法读取或匹配 App 的主机指纹记录，管理连接已停止；请更新或重新安装 App。"
 case .bridge: return "服务器连接程序不可用，请检查部署状态。"
 case .timeout: return "请求等待超时；已提交的操作将按原编号核验。"
 case .cancelled: return "连接已取消。"
 case .protocolError: return "服务器返回了不匹配的连接协议。"
 case .busy: return "当前请求较多，请稍后再试。"
 case .disconnected: return "连接已中断，请检查 VPN 或重新登录 JumpServer。"
 }}
 var requiresLogin: Bool { if case .authentication = self { return true }; return false }
 var retryable: Bool { switch self { case .disconnected, .timeout: return true; default: return false } }
}

struct SSHHTTPResponse { let status: Int; let body: Data }
private struct WireRequest: Encodable {
 let version = 1
 let id: String; let method: String; let route: String; let requestId: String?; let contentType: String; let body: String
}
private struct WireResponse: Decodable {
 let version: Int; let kind: String?; let id: String?; let status: Int?; let body: String?
}

/// One authenticated SSH exec session. Framed requests are correlated by ID, never replayed.
final class SSHTransport: @unchecked Sendable {
 private struct Pending {
  let bytes: Data
  let continuation: CheckedContinuation<SSHHTTPResponse, Error>
  let timeout: DispatchWorkItem
  var sent = false
 }
 private let queue = DispatchQueue(label: "cn.linlee.agent-console.ssh-state")
 private let writer = DispatchQueue(label: "cn.linlee.agent-console.ssh-writer")
 private var process: Process?
 private var input: FileHandle?
 private var output: FileHandle?
 private var buffer = Data()
 private var ready = false
 private var closed = true
 private var pending: [String: Pending] = [:]
 private var order: [String] = []
 private var hasStarted = false
 private final class CancellationTicket: @unchecked Sendable {
  private let lock = NSLock(); private var value = false
  func cancel(){lock.lock(); value = true; lock.unlock()}
  var isCancelled: Bool {lock.lock(); defer{lock.unlock()}; return value}
 }
 private var startupTimeout: DispatchWorkItem?
 var onClose: ((SSHFailure) -> Void)?

 // OpenSSH parses -o values as ssh_config, even when Process passes one argv item.
 // Quote the filename so a Finder-generated directory such as “v0.4 2” stays intact.
 static func knownHostsOption(_ path: String) -> String {
  let escaped = path.replacingOccurrences(of: "\\", with: "\\\\")
   .replacingOccurrences(of: "\"", with: "\\\"")
   .replacingOccurrences(of: "%", with: "%%")
  return "UserKnownHostsFile=\"" + escaped + "\""
 }

 static func classifyFailure(_ diagnostic: String) -> SSHFailure {
  let text = diagnostic.lowercased()
  if text.contains("host identification has changed") { return .hostKey }
  if text.contains("host key verification failed") { return .hostKeyRecord }
  if text.contains("permission denied") || text.contains("authentication failed") { return .authentication }
  if text.contains("agent_console_bridge_unavailable") || text.contains("can't open file") || text.contains("a password is required") { return .bridge }
  return .disconnected
 }

 func start(user: String, interactive: Bool) throws {
  guard !user.isEmpty, user.count <= 180, user.range(of: "^[A-Za-z0-9_.@#-]+$", options: .regularExpression) != nil, !user.hasPrefix("-") else { throw SSHFailure.authentication }
  let account = user.hasPrefix("JMS-") || user.contains("#") ? user : user + "#ubuntu#00000000-0000-0000-0000-000000000001"
  let pin = Bundle.main.resourceURL!.appendingPathComponent("Resources/ssh/known_hosts").path
  guard FileManager.default.isReadableFile(atPath: pin) else { throw SSHFailure.hostKeyRecord }
  let askpass = Bundle.main.resourceURL!.appendingPathComponent("ssh-askpass.sh").path
  let args = ["-F", "/dev/null", "-T", "-p", "2222", "-l", account,
              "-o", "StrictHostKeyChecking=yes", "-o", Self.knownHostsOption(pin),
              "-o", "GlobalKnownHostsFile=/dev/null", "-o", "ConnectTimeout=10",
              "-o", "NumberOfPasswordPrompts=1", "-o", "ServerAliveInterval=15",
              "-o", "ServerAliveCountMax=2", "-o", "LogLevel=ERROR",
              "-o", "BatchMode=" + (interactive ? "no" : "yes"),
              "jump.example.invalid", "sudo -n /usr/bin/python3 -I -u /opt/agent-console/server/stdio_bridge.py"]
  let env = ["PATH": "/usr/bin:/bin", "HOME": FileManager.default.homeDirectoryForCurrentUser.path,
             "SSH_ASKPASS": askpass, "SSH_ASKPASS_REQUIRE": "force", "DISPLAY": ":0",
             "LANG": "en_US.UTF-8"]
  try startProcess(executable: "/usr/bin/ssh", arguments: args, environment: env)
 }

 // Also used by the deterministic pipe/protocol test harness, without production credentials.
 func startProcess(executable: String, arguments: [String], environment: [String: String]) throws {
  signal(SIGPIPE, SIG_IGN)
  try queue.sync {
   guard closed, !hasStarted else { throw SSHFailure.busy }; hasStarted = true
   let p = Process(), stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
   p.executableURL = URL(fileURLWithPath: executable); p.arguments = arguments; p.environment = environment
   p.standardInput = stdin; p.standardOutput = stdout; p.standardError = stderr
   closed = false; ready = false; buffer = Data(); process = p
   input = stdin.fileHandleForWriting; output = stdout.fileHandleForReading
   stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
    let data = handle.availableData
    if data.isEmpty { handle.readabilityHandler = nil; return }
    self?.queue.async { [weak self] in self?.consume(data) }
   }
   do { try p.run() } catch { finish(.disconnected, notify: false); throw error }
   // Drain stderr off the main thread, retain only enough to classify fixed SSH failures.
   DispatchQueue.global(qos: .utility).async { [weak self] in
    var diagnostic = Data()
    while true {
     let chunk = stderr.fileHandleForReading.availableData
     if chunk.isEmpty { break }
     if diagnostic.count < 8192 { diagnostic.append(chunk.prefix(8192 - diagnostic.count)) }
    }
    p.waitUntilExit()
    let text = String(data: diagnostic, encoding: .utf8)?.lowercased() ?? ""
    let failure = Self.classifyFailure(text)
    self?.queue.async { [weak self] in self?.finish(failure, notify: true) }
   }
   let timeout = DispatchWorkItem { [weak self] in self?.finish(.timeout, notify: true) }
   startupTimeout = timeout
   // Includes time for the user to complete the secure SSH/MFA prompt.
   queue.asyncAfter(deadline: .now() + 180, execute: timeout)
  }
 }

 func request(route: String, method: String, body: Data?, contentType: String, requestID: String?, timeout: Double = 45) async throws -> SSHHTTPResponse {
  guard (body?.count ?? 0) <= 22 * 1024 * 1024 else { throw SSHFailure.protocolError }
  let id = UUID().uuidString
  let ticket = CancellationTicket()
  var bytes = try JSONEncoder().encode(WireRequest(id: id, method: method, route: route, requestId: requestID, contentType: contentType, body: body?.base64EncodedString() ?? ""))
  bytes.append(10)
  let frame = bytes
  return try await withTaskCancellationHandler(operation: {
   try Task.checkCancellation()
   return try await withCheckedThrowingContinuation { continuation in
    queue.async { [weak self] in
     guard let self else { continuation.resume(throwing: SSHFailure.disconnected); return }
     if ticket.isCancelled { continuation.resume(throwing: CancellationError()); return }
     guard !self.closed else { continuation.resume(throwing: SSHFailure.disconnected); return }
     guard self.pending.count < 16, self.pending.values.reduce(0, { $0 + $1.bytes.count }) + frame.count <= 64 * 1024 * 1024 else { continuation.resume(throwing: SSHFailure.busy); return }
     let deadline = DispatchWorkItem { [weak self] in self?.complete(id, result: .failure(SSHFailure.timeout)) }
     self.pending[id] = Pending(bytes: frame, continuation: continuation, timeout: deadline)
     self.order.append(id)
     // Login can take longer than an established request.
     self.queue.asyncAfter(deadline: .now() + (self.ready ? timeout : max(timeout, 180)), execute: deadline)
     self.flush()
    }
   }
  }, onCancel: { [weak self] in
   ticket.cancel()
   self?.queue.async { [weak self] in
    guard let self else { return }
    if self.pending[id] != nil { self.complete(id, result: .failure(CancellationError())) }
   }
  })
 }

 func stop() { queue.async { self.finish(.cancelled, notify: false) } }

 private func consume(_ bytes: Data) {
  guard !closed else { return }
  buffer.append(bytes)
  while let newline = buffer.firstIndex(of: 10) {
   let frame = Data(buffer[..<newline]); buffer.removeSubrange(...newline)
   guard frame.count <= 6 * 1024 * 1024, let response = try? JSONDecoder().decode(WireResponse.self, from: frame), response.version == 1 else { finish(.protocolError, notify: true); return }
   if response.kind == "ready", !ready {
    ready = true; startupTimeout?.cancel(); startupTimeout = nil; flush(); continue
   }
   guard ready, let id = response.id, let status = response.status, (100...599).contains(status), let encoded = response.body, let raw = Data(base64Encoded: encoded), raw.count <= 4 * 1024 * 1024 else { finish(.protocolError, notify: true); return }
   complete(id, result: .success(SSHHTTPResponse(status: status, body: raw)))
  }
  if buffer.count > 6 * 1024 * 1024 { finish(.protocolError, notify: true) }
 }

 private func flush() {
  guard ready, !closed, let handle = input else { return }
  var inFlight = pending.values.filter(\.sent).count
  for id in order where inFlight < 4 {
   guard var item = pending[id], !item.sent else { continue }
   item.sent = true; pending[id] = item; inFlight += 1
   let bytes = item.bytes
   writer.async { [weak self] in
    do { try handle.write(contentsOf: bytes) }
    catch { self?.queue.async { [weak self] in self?.finish(.disconnected, notify: true) } }
   }
  }
 }

 private func complete(_ id: String, result: Result<SSHHTTPResponse, Error>) {
  guard let item = pending.removeValue(forKey: id) else { return }
  order.removeAll { $0 == id }; item.timeout.cancel(); item.continuation.resume(with: result); flush()
 }

 private func finish(_ failure: SSHFailure, notify: Bool) {
  guard !closed else { return }
  closed = true; ready = false; startupTimeout?.cancel(); startupTimeout = nil
  output?.readabilityHandler = nil
  try? input?.close(); input = nil
  if let process, process.isRunning { process.terminate() }
  process = nil; output = nil; buffer = Data()
  let items = pending.values; pending = [:]; order = []
  for item in items { item.timeout.cancel(); item.continuation.resume(throwing: failure) }
  if notify { onClose?(failure) }
 }
}
