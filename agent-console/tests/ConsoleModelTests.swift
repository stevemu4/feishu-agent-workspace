import Foundation

private struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

private func check(_ ok: Bool, _ message: String) throws {
    if !ok { throw Failure(message: message) }
}

@MainActor private func until(_ message: String, _ condition: () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(8)
    while !condition() {
        guard Date() < deadline else { throw Failure(message: message) }
        try await Task.sleep(for: .milliseconds(20))
    }
}

@MainActor private final class Monitor {
    var status: [String: Int] = [:]
    var logIsRedacted = true
    var hold: String?
    var waiting: CheckedContinuation<Void, Never>?
    var count: [String: Int] = [:]

    func read(_ path: String) async throws -> (Data, Int) {
        count[path, default: 0] += 1
        let code = status[path] ?? 200
        let payload: Any
        if path == "/overview" {
            // Deliberately sparse, with an additional future Agent id.
            let ids = ["meeting", "extra", "consumer", "consumer", "contract"]
            let agents = ids.map { ["id": $0, "name": $0, "machine": "daily", "unit": "test",
                "state": "ok", "headline": "ok", "detail": "", "connection": "connected",
                "reachable": true, "canRestart": false, "automations": []] as [String: Any] }
            payload = ["version": 1, "demo": false, "observedAt": "now", "agents": agents, "server": [:], "stats": [:]] as [String: Any]
        } else if path == "/web-projects" {
            payload = ["version": 1, "observedAt": "now", "projects": []] as [String: Any]
        } else if path.contains("/logs?") {
            payload = ["text": path, "redacted": logIsRedacted] as [String: Any]
        } else { payload = ["items": []] }
        let bytes = try JSONSerialization.data(withJSONObject: payload)
        if hold == path {
            hold = nil
            await withCheckedContinuation { waiting = $0 }
        }
        return (bytes, code)
    }

    func resume() { waiting?.resume(); waiting = nil }
}

@main struct ModelTests {
    @MainActor private static func testMonitor() async throws {
        let monitor = Monitor()
        let model = ConsoleModel(automaticallyRefresh: false, publicRequest: monitor.read)
        await model.connectPublic()
        try check(model.connected && !model.canManage, "read-only connected")
        try check(model.agents.map(\.id) == ["consumer","project","contract","meeting"] && !model.agents[1].reachable, "stable card identities")
        await model.refresh()
        try check(monitor.count["/web-projects"] == 1, "site cache")
        model.tab = "任务动态"
        monitor.status["/runs"] = 503
        await model.refresh()
        try check(model.connected && model.historyError != nil, "unavailable history must leave overview connected")
        monitor.status["/runs"] = 200
        await model.refresh()
        try check(model.historyError == nil, "history recovers")

        await model.select("consumer")
        monitor.hold = "/agents/consumer/logs?level=all"
        let stale = Task { await model.logs() }
        try await until("first filter in flight") { monitor.waiting != nil }
        model.logLevel = "error"
        await model.logs()
        monitor.resume()
        await stale.value
        try check(model.log.hasSuffix("level=error"), "late filter cannot replace current log")
        monitor.logIsRedacted = false
        await model.logs()
        try check(!model.log.contains("level=error") && model.log.contains("脱敏"), "unredacted response withheld")
        monitor.logIsRedacted = true
        monitor.status["/overview"] = 401
        await model.refresh(force: true)
        try check(model.needsLogin && !model.connected && model.log.isEmpty && model.webSnapshot == nil, "expiry clears prior data")
        monitor.status["/overview"] = 200
        await model.connectPublic()
        try check(model.connected && model.selection == "consumer" && !model.log.isEmpty, "reconnect rehydrates visible detail")

        monitor.hold = "/overview"
        let previous = Task { await model.refresh() }
        try await until("old session in flight") { monitor.waiting != nil }
        await model.connectPublic()
        try check(model.connected, "new connection starts during previous read")
        model.disconnect()
        monitor.resume()
        await previous.value
        try check(!model.connected && model.overview == nil && model.log.isEmpty, "stale reply ignored after disconnect")
        print("PASS monitor: connection generations, authentication expiry, history isolation, redaction, filter ordering, site cache, stable cards")
    }

    @MainActor private static func testManagement() async throws {
        let monitor = Monitor()
        let fixture = CommandLine.arguments[1]
        let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let model = ConsoleModel(automaticallyRefresh: false, publicRequest: monitor.read, startSSH: { bridge, _, _ in
            try bridge.startProcess(executable: "/usr/bin/python3", arguments: ["-u", fixture, directory.path],
                                    environment: ["PATH": "/usr/bin:/bin"])
        })
        model.sshUser = "JMS-TEST"
        defer { model.disconnect() }
        await model.connect()
        await model.select("consumer")
        try check(model.canManage && !model.actions.isEmpty, "management details")
        func job(_ id: String) -> Job {
            Job(id: id, agentId: "consumer", action: "generate", title: id, source: "操作台", preview: true,
                state: "ok", createdAt: "now", finishedAt: nil, error: nil, steps: nil)
        }
        let slow = Task { await model.showResult(job("slow")) }
        try await until("old result in flight") { FileManager.default.fileExists(atPath: directory.appendingPathComponent("reading").path) }
        await model.showResult(job("latest"))
        try Data().write(to: directory.appendingPathComponent("release"))
        await slow.value
        try check(model.currentJob?.id == "latest" && model.result == "result latest", "selected task owns its result")
        await model.refresh(force: true)
        try check(model.currentJob?.id == "latest" && model.result == "result latest", "manual refresh preserves selected result")

        await model.perform(model.actions[0], values: ["preview": .bool(true)], file: nil,
                            agent: "consumer", connection: model.connectionID)
        try check(model.error?.contains("原编号") == true, "ambiguous acknowledgement should trigger lookup")
        let ledger = directory.appendingPathComponent("submissions")
        let id = try String(contentsOf: ledger, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        try await until("first receipt found") { model.currentJob?.id == id }
        await model.connectPublic()
        try check(!model.canManage && model.currentJob == nil, "read-only fallback clears private results")
        await model.connect()
        try check(model.canManage && !model.actions.isEmpty, "management details reload on reconnect")
        try await until("receipt resumes after reconnect") { model.currentJob?.id == id }
        try check(try String(contentsOf: ledger, encoding: .utf8).split(separator: "\n").count == 1, "no mutation replay")
        print("PASS management fixture: out-of-order result, refresh, ambiguous POST, original receipt after read-only round trip, one submission")
    }

    @MainActor private static func testDemo() async throws {
        let model = ConsoleModel(automaticallyRefresh: false)
        let other = ConsoleModel(automaticallyRefresh: false)
        defer { model.disconnect(); other.disconnect() }
        async let first: Void = model.connect(demonstration: true)
        async let second: Void = other.connect(demonstration: true)
        _ = await (first, second)
        try check(model.connected && other.connected && model.demo && other.demo, "two isolated demos ready on first connect")
        await model.select("consumer")
        guard let action = model.actions.first else { throw Failure(message: "missing demo actions") }
        await model.perform(action, values: ["preview": .bool(true), "confirm": .bool(false)], file: nil,
                            agent: "consumer", connection: model.connectionID)
        try await until("demo preview completes") { model.currentJob?.state == "ok" && model.result.contains("演示结果") }
        await other.select("consumer")
        try check(other.runs.isEmpty, "demo instances have independent histories")
        let priorRevision = model.config["revision"]
        try await model.updateConfig(["timeoutSeconds": .int(45)], agent: "consumer", revision: priorRevision, connection: model.connectionID)
        try check(model.config["revision"] != priorRevision, "configuration shows new revision")
        do {
            try await model.updateConfig(["timeoutSeconds": .int(12)], agent: "consumer", revision: priorRevision, connection: model.connectionID)
            throw Failure(message: "stale config accepted")
        } catch ConsoleError.http(409, _) {}
        await model.select("contract")
        guard let review = model.actions.first else { throw Failure(message: "missing upload action") }
        let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let file = directory.appendingPathComponent("演示合同.pdf")
        try Data("%PDF-1.4\nfixture".utf8).write(to: file)
        await model.perform(review, values: ["preview": .bool(true), "confirm": .bool(false)], file: file,
                            agent: "contract", connection: model.connectionID)
        try await until("contract upload completes") { model.currentJob?.state == "ok" && model.result.contains("演示结果") }
        try FileHandle(forWritingTo: file).truncate(atOffset: 20*1024*1024+1)
        let priorJob = model.currentJob?.id
        await model.perform(review, values: ["preview": .bool(true)], file: file, agent: "contract", connection: model.connectionID)
        try check(model.error?.contains("20 MB") == true && model.currentJob?.id == priorJob, "oversized file never submitted")
        await model.restart(agent: "contract", connection: model.connectionID)
        try await until("demo restart receipt") { model.notice?.contains("重启指令已执行") == true }
        await model.select(nil)
        model.tab = "操作记录"
        await model.refresh()
        try check(!model.audits.isEmpty, "demo audit list")
        model.disconnect()
        await other.refresh()
        try check(!model.connected && other.connected, "closing one demo leaves the other connected")
        print("PASS bundled demo: two instances, ready at startup, preview, contract upload and size cap, configuration conflict, simulated restart, audit, cleanup")
    }

    @MainActor private static func run() async throws {
        let offline = ConsoleModel(automaticallyRefresh: false)
        await offline.selectWebProject("workshop")
        offline.openWebsite("workshop")
        try check(!offline.connected && offline.workshopPresented, "workshop opens inside the disconnected console")
        offline.workshopPresented = false
        try check(offline.webSelection == "workshop", "return to the originating monitoring view")
        try check(timeText("2026-11-18T00:00:00Z") == "11-18 08:00:00" && timeText("2026-11-18T00:00:00.123Z") == "11-18 08:00:00", "Beijing time with and without fractions")
        try check(!Value.number(1e30).text.isEmpty, "large numbers render safely")
        let schema = Value.object(["type": .string("integer"), "minimum": .int(1)])
        try check(!Value.fieldInput("", schema: schema).isValidField(schema) && Value.fieldInput("5", schema: schema).isValidField(schema), "blank integer stays invalid")
        try await testMonitor()
        try await testManagement()
        try await testDemo()
    }

    @MainActor static func main() async {
        do { try await run() }
        catch {
            FileHandle.standardError.write(Data("FAIL: \(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }
}
