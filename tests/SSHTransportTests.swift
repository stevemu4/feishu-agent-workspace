import Foundation
@main struct TransportTests {
 static func make() throws -> SSHTransport {
  let t=SSHTransport()
  try t.startProcess(executable:"/usr/bin/python3",arguments:["-u",CommandLine.arguments[1]],environment:["PATH":"/usr/bin:/bin"])
  return t
 }
 static func get(_ t:SSHTransport,_ route:String,_ body:Data?=nil,_ timeout:Double=3) async throws -> SSHHTTPResponse {
  try await t.request(route:route,method:body == nil ? "GET":"POST",body:body,contentType:"application/json",requestID:body == nil ? nil:UUID().uuidString,timeout:timeout)
 }
 static func check(_ condition:Bool,_ message:String) throws {if !condition {throw NSError(domain:message,code:1)}}
 static func main() async throws {
  // Invoke the installed OpenSSH parser: injecting a second filename would alter this output.
  let pinPath = "/tmp/AgentConsole-v0.4 2/Agent操作台.app/known_hosts"
  let parser = Process(), parsed = Pipe()
  parser.executableURL = URL(fileURLWithPath:"/usr/bin/ssh")
  parser.arguments = ["-G","-F","/dev/null","-o",SSHTransport.knownHostsOption(pinPath),"localhost"]
  parser.standardOutput = parsed; parser.standardError = FileHandle.nullDevice
  try parser.run()
  let config = String(decoding:parsed.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self)
  parser.waitUntilExit()
  try check(parser.terminationStatus == 0 && config.contains("userknownhostsfile \(pinPath)\n"),"OpenSSH accepts quoted Unicode path")
  try check(SSHTransport.knownHostsOption(pinPath) == "UserKnownHostsFile=\"\(pinPath)\"","filename stays one config value")
  if case .hostKeyRecord = SSHTransport.classifyFailure("No RSA host key is known. Host key verification failed.") {} else {throw NSError(domain:"missing record misreported as changed identity",code:1)}
  if case .hostKey = SSHTransport.classifyFailure("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! Host key verification failed.") {} else {throw NSError(domain:"changed identity not detected",code:1)}
  if case .authentication = SSHTransport.classifyFailure("Permission denied (password,publickey).") {} else {throw NSError(domain:"authentication not detected",code:1)}
  let t=try make();defer{t.stop()}
  let first=try await get(t,"/fragment");try check(String(data:first.body,encoding:.utf8)=="/fragment","fragmentation")
  async let slow=get(t,"/slow")
  async let fast=get(t,"/fast")
  let pair=try await(slow,fast)
  try check(String(data:pair.0.body,encoding:.utf8)=="/slow" && String(data:pair.1.body,encoding:.utf8)=="/fast","correlation")
  try await withThrowingTaskGroup(of:Void.self){group in
   for i in 0..<12 {group.addTask {let r=try await get(t,"/batch-\(i)");try check(String(data:r.body,encoding:.utf8)=="/batch-\(i)","bounded queue")}}
   try await group.waitForAll()
  }
  let binary=Data((0..<1024*1024).map{UInt8($0%256)})
  let echoed=try await get(t,"/binary",binary);try check(echoed.body==binary,"binary roundtrip")
  let conflict=try await get(t,"/conflict");try check(conflict.status==409,"HTTP status")
  let cancelled=Task{try await get(t,"/slow")}
  try await Task.sleep(for:.milliseconds(20));cancelled.cancel()
  do{_=try await cancelled.value;throw NSError(domain:"cancel ignored",code:1)}catch is CancellationError{}
  do{_=try await get(t,"/hang",nil,0.05);throw NSError(domain:"timeout ignored",code:1)}catch SSHFailure.timeout{}
  try await Task.sleep(for:.milliseconds(400))
  let after=try await get(t,"/after");try check(after.status==200,"late response ignored")
  let disconnect=try make()
  do{_=try await get(disconnect,"/disconnect");throw NSError(domain:"disconnect ignored",code:1)}catch SSHFailure.disconnected{}
  let bad=try make()
  do{_=try await get(bad,"/bad");throw NSError(domain:"version ignored",code:1)}catch SSHFailure.protocolError{}
  let stopped=try make();stopped.stop()
  do{_=try await get(stopped,"/stopped");throw NSError(domain:"stop ignored",code:1)}catch SSHFailure.disconnected{}
  print("PASS: OpenSSH path with spaces/Unicode, host-key error classification, fragmented frames, out-of-order correlation, 12 queued reads, 1 MiB binary, HTTP error, cancellation, timeout, late reply, disconnect, protocol mismatch, explicit stop")
 }
}
