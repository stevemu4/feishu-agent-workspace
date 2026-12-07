import Foundation
import AppKit
import UserNotifications

enum ConsoleError: Error, LocalizedError {
    case message(String), http(Int, String)

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        case .http(let code, let text): return "\(code) · \(text)"
        }
    }
}

@MainActor final class ConsoleModel: ObservableObject {
    @Published var overview: Overview?
    @Published var selection: String?
    @Published var tab = "全局"
    @Published var connected = false
    @Published var connectionLabel = "未连接"
    @Published var error: String?
    @Published var actions: [ActionDefinition] = []
    @Published var runs: [Job] = []
    @Published var allRuns: [Job] = []
    @Published var audits: [AuditRow] = []
    @Published var historyError: String?
    @Published var detailError: String?
    @Published var log = ""
    @Published var logLevel = "all"
    @Published var currentJob: Job?
    @Published var result = ""
    @Published var config: Value = .null
    @Published var resources: Value = .null
    var opensManagementSettings = false
    @Published var settings = false
    @Published var notice: String?
    @Published var demo = false
    @Published var busy = false
    @Published var needsLogin = false
    @Published var publicMode = true
    @Published var publicLogin = false
    @Published var sshUser = UserDefaults.standard.string(forKey: "jumpServerUser") ?? ""
    @Published var webSelection: String?
    @Published var workshopPresented = false
    @Published var webSnapshot: WebSnapshot?
    @Published var webError: String?
    @Published var webLoading = false

    private let publicRequest: @MainActor (String) async throws -> (Data, Int)
    private let startSSH: (SSHTransport, String, Bool) throws -> Void
    private let session: URLSession
    private var transport: SSHTransport?
    private var process: Process?
    private var demoPort: Int?
    private var demoToken = ""
    private var refreshTask: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var wakeObserver: NSObjectProtocol?
    private var connectionDesired = true
    private var retryAt = Date.distantPast
    private var retryCount = 0
    private var generation = 0
    private var detailRevision = 0
    private var logRevision = 0
    private var historyRevision = 0
    private var webGeneration = 0
    private var detailReadAt = Date.distantPast
    private var webReadAt = Date.distantPast
    private var controlsLoaded = false
    private var focusedJobID: String?
    private var offlineSince: [String: Date] = [:]
    private var notified = Set<String>()

    private struct Receipt {
        let agent: String
        let restart: Bool
        let demo: Bool
    }
    private var receipts: [String: Receipt] = [:]
    private var jobTimers: [String: Task<Void, Never>] = [:]

    var agents: [AgentInfo] {
        AgentInfo.identities.map { identity in
            overview?.agents.first { $0.id == identity.0 } ?? AgentInfo.unavailable(identity)
        }
    }
    var selected: AgentInfo? { agents.first { $0.id == selection } }
    var canManage: Bool { connected && !publicMode }
    var restartPending: Bool {
        receipts.values.contains { $0.agent == selection && $0.restart && $0.demo == demo }
    }

    init(automaticallyRefresh: Bool = true,
         publicRequest: @escaping @MainActor (String) async throws -> (Data, Int) = PublicAccess.request,
         startSSH: @escaping (SSHTransport, String, Bool) throws -> Void = { try $0.start(user: $1, interactive: $2) },
         configuration: URLSessionConfiguration = .ephemeral) {
        self.publicRequest = publicRequest
        self.startSSH = startSSH
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 12
        configuration.timeoutIntervalForResource = 30
        session = URLSession(configuration: configuration)
        guard automaticallyRefresh else { return }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.connectionDesired else { return }
                self.retryAt = .distantPast
                await self.refresh(force: true)
            }
        }
        timer = Task { [weak self] in
            while !Task.isCancelled {
                guard self != nil else { return }
                await self?.refresh()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    deinit {
        timer?.cancel()
        if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
    }

    private func clearDetails() {
        detailRevision += 1
        logRevision += 1
        detailReadAt = .distantPast
        controlsLoaded = false
        actions = []
        runs = []
        config = .null
        resources = .null
        log = ""
        detailError = nil
        focusedJobID = nil
        currentJob = nil
        result = ""
    }

    private func invalidate() {
        connected = false
        overview = nil
        clearDetails()
        historyRevision += 1
        allRuns = []
        audits = []
        historyError = nil
        webGeneration += 1
        webReadAt = .distantPast
        webSnapshot = nil
        webError = nil
        webLoading = false
    }

    func disconnect() {
        generation += 1
        connectionDesired = false
        refreshTask?.cancel()
        refreshTask = nil
        transport?.stop()
        transport = nil
        if let process, process.isRunning { process.terminate() }
        process = nil
        demoPort = nil
        demoToken = ""
        for task in jobTimers.values { task.cancel() }
        jobTimers.removeAll()
        // Real receipts stay in memory for the next management login. A demo is disposable.
        receipts = receipts.filter { !$0.value.demo }
        if demo { publicMode = true }
        demo = false
        needsLogin = false
        busy = false
        retryCount = 0
        retryAt = .distantPast
        offlineSince.removeAll()
        notice = nil
        error = nil
        invalidate()
        connectionLabel = "未连接"
    }

    func connectPublic() async {
        disconnect()
        publicMode = true
        connectionDesired = true
        connectionLabel = "正在连接监控站…"
        await refresh()
    }

    func signOutPublic() async {
        disconnect()
        publicMode = true
        receipts.removeAll()
        let g = generation
        await PublicAccess.signOut()
        if generation == g { connectionLabel = "外网登录已退出" }
    }

    func connect(demonstration: Bool = false) async {
        sshUser = sshUser.trimmingCharacters(in: .whitespacesAndNewlines)
        guard demonstration || !sshUser.isEmpty else {
            error = "请填写 JumpServer 登录用户名或 SSH 向导的临时用户名"
            return
        }
        disconnect()
        let g = generation
        publicMode = false
        demo = demonstration
        connectionDesired = true
        if demonstration {
            demoToken = UUID().uuidString + UUID().uuidString
        } else if !sshUser.hasPrefix("JMS-") {
            UserDefaults.standard.set(sshUser, forKey: "jumpServerUser")
        }
        do {
            try await launch(interactive: true)
            guard generation == g else { return }
            await refresh()
        } catch {
            guard generation == g else { return }
            self.error = error.localizedDescription
            connectionLabel = "连接失败"
            connectionDesired = false
        }
    }

    private func launch(interactive: Bool = false) async throws {
        let g = generation
        if demo {
            try await launchDemo(generation: g)
            return
        }
        let bridge = SSHTransport()
        transport = bridge
        bridge.onClose = { [weak self, weak bridge] failure in
            Task { @MainActor in
                guard let self, self.generation == g, self.transport === bridge else { return }
                self.transport = nil
                self.invalidate()
                self.connectionLabel = failure.localizedDescription
                self.retryCount += 1
                self.retryAt = Date().addingTimeInterval(pow(2.0, Double(min(4, self.retryCount - 1))))
                self.needsLogin = !failure.retryable || self.retryCount > 3
                if failure.retryable && self.needsLogin { self.connectionLabel = "连接未恢复，请检查 VPN 后重新连接。" }
                let hasLogin = await PublicAccess.cookie() != nil
                guard hasLogin, self.generation == g, self.connectionDesired, self.transport == nil else { return }
                await self.connectPublic()
                guard self.generation == g + 1, self.publicMode else { return }
                self.notice = "管理连接中断。\(failure.localizedDescription) " +
                    (self.connected ? "已切换外网只读。" : "外网只读暂未连上。")
            }
        }
        do { try startSSH(bridge, sshUser, interactive) }
        catch { transport = nil; throw error }
        connectionLabel = interactive ? "正在登录 JumpServer…" : "正在重新连接…"
    }

    private func launchDemo(generation g: Int) async throws {
        let node = resourceURL("demo/bin/node")
        guard FileManager.default.isExecutableFile(atPath: node.path) else {
            throw ConsoleError.message("演示运行时缺失，请重新安装 App")
        }
        let child = Process()
        let ready = Pipe()
        child.executableURL = node
        child.arguments = [resourceURL("demo/server/demo.mjs").path]
        child.environment = ["PATH": "/usr/bin:/bin", "GATEWAY_TOKEN": demoToken,
                             "CONSOLE_MANAGED_DEMO": "1", "TMPDIR": NSTemporaryDirectory()]
        child.standardInput = Pipe()
        child.standardOutput = ready
        child.standardError = FileHandle.nullDevice
        child.terminationHandler = { [weak self] finished in
            Task { @MainActor in
                guard let self, self.generation == g, self.process === finished else { return }
                self.process = nil
                self.demoPort = nil
                self.invalidate()
                self.connectionLabel = "演示连接中断"
                self.retryCount += 1
                self.needsLogin = self.retryCount > 3
                self.retryAt = Date().addingTimeInterval(2)
            }
        }
        try child.run()
        process = child
        connectionLabel = "正在启动演示…"
        let deadline = Task {
            try await Task.sleep(for: .seconds(10))
            if child.isRunning { child.terminate() }
        }
        defer { deadline.cancel() }
        let bytes = await Task.detached {
            // A Darwin pipe can remain open for the child's lifetime after Node writes its line.
            var line = Data()
            while line.count < 8 {
                guard let byte = try? ready.fileHandleForReading.read(upToCount: 1), !byte.isEmpty else { break }
                if byte.first == 10 { return line }
                line.append(byte)
            }
            return Data()
        }.value
        guard generation == g else { throw CancellationError() }
        guard process === child, child.isRunning,
              let port = Int(String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)),
              (1024...65535).contains(port) else {
            if child.isRunning { child.terminate() }
            throw ConsoleError.message("本机演示服务启动失败，请重新打开演示。")
        }
        demoPort = port
    }

    func request<T: Decodable>(_ route: String, method: String = "GET", value: Value? = nil,
                               id: String? = nil, data: Data? = nil, contentType: String = "application/json") async throws -> T {
        let g = generation
        let body = try data ?? value.map { try JSONEncoder().encode($0) }
        let bytes: Data
        let status: Int
        do {
            if publicMode {
                guard method == "GET" else { throw ConsoleError.message("执行操作请连接 VPN 和 JumpServer") }
                (bytes, status) = try await publicRequest(route)
            } else if demo {
                guard let demoPort, let url = URL(string: "http://127.0.0.1:\(demoPort)\(route)") else {
                    throw ConsoleError.message("演示服务尚未就绪")
                }
                var request = URLRequest(url: url)
                request.httpMethod = method
                request.setValue("Bearer " + demoToken, forHTTPHeaderField: "Authorization")
                request.setValue(contentType, forHTTPHeaderField: "Content-Type")
                if let id { request.setValue(id, forHTTPHeaderField: "X-Request-ID") }
                request.httpBody = body
                let (b, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse else { throw ConsoleError.message("服务器响应无效") }
                (bytes, status) = (b, http.statusCode)
            } else {
                guard let transport else { throw SSHFailure.disconnected }
                let response = try await transport.request(route: route, method: method, body: body,
                                                            contentType: contentType, requestID: id)
                (bytes, status) = (response.body, response.status)
            }
        } catch {
            guard g == generation else { throw CancellationError() }
            throw error
        }
        guard g == generation else { throw CancellationError() }
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(Value.self, from: bytes))?["error"].text ?? ""
            throw ConsoleError.http(status, message)
        }
        return try JSONDecoder().decode(T.self, from: bytes)
    }

    func refresh(force: Bool = false) async {
        guard connectionDesired else { return }
        let g = generation
        if let refreshTask {
            await refreshTask.value
        } else {
            let task = Task { await self.readOverview(g, force: force) }
            refreshTask = task
            await task.value
            if generation == g { refreshTask = nil }
        }
        guard generation == g, connected else { return }
        if selection != nil { await refreshDetail(force: force) }
        else if tab == "全局" { await refreshWebProjects(force: force) }
        else { await refreshHistory() }
    }

    private func readOverview(_ g: Int, force: Bool) async {
        guard g == generation, connectionDesired else { return }
        if publicMode {
            if needsLogin && !force && Date() < retryAt { return }
        } else {
            if !connected { checkDisconnectedNotifications() }
            if demo ? process == nil : transport == nil {
                guard !needsLogin, Date() >= retryAt else { return }
                do { try await launch() }
                catch {
                    guard generation == g else { return }
                    connectionLabel = error.localizedDescription
                    needsLogin = true
                    return
                }
            }
            if demo && demoPort == nil { return }
        }
        do {
            let latest: Overview = try await request("/overview")
            guard generation == g else { return }
            guard latest.version == 1, latest.demo == demo else { throw ConsoleError.message("状态接口版本或环境不匹配") }
            let reconnected = !connected
            overview = latest
            connected = true
            needsLogin = false
            retryCount = 0
            connectionLabel = publicMode ? "外网只读已连接 · 无需 VPN" : demo ? "演示环境 · 示例数据" : "JumpServer 已连接"
            checkNotifications(latest)
            if canManage && reconnected {
                if focusedJobID == nil, let selection {
                    focusedJobID = receipts.first { $0.value.agent == selection && $0.value.demo == demo }?.key
                }
                for (id, receipt) in receipts where receipt.demo == demo && jobTimers[id] == nil {
                    watchJob(id, receipt)
                }
            }
        } catch {
            guard g == generation, !Task.isCancelled else { return }
            invalidate()
            if publicMode {
                if case ConsoleError.http(401, _) = error {
                    needsLogin = true
                    retryAt = Date().addingTimeInterval(30)
                    connectionLabel = "登录监控站后即可查看，无需 VPN"
                } else {
                    needsLogin = false
                    connectionLabel = "暂时无法获取新状态，联网后自动恢复"
                }
            } else if !needsLogin && (demo || transport != nil) {
                checkDisconnectedNotifications()
                connectionLabel = "状态读取失败，正在核验连接"
            }
        }
    }

    private func refreshHistory() async {
        let page = tab
        guard page == "任务动态" || (page == "操作记录" && canManage) else { return }
        historyRevision += 1
        let revision = historyRevision
        do {
            if page == "任务动态" {
                let response: ListResponse<Job> = try await request("/runs")
                guard revision == historyRevision, page == tab else { return }
                allRuns = response.items
            } else {
                let response: ListResponse<AuditRow> = try await request("/audit")
                guard revision == historyRevision, page == tab else { return }
                audits = response.items
            }
            historyError = nil
        } catch {
            guard revision == historyRevision, page == tab else { return }
            if page == "任务动态" { allRuns = [] } else { audits = [] }
            historyError = "\(page)暂不可读取，请刷新重试。"
        }
    }

    func refreshWebProjects(force: Bool = false) async {
        guard connected, !demo, !webLoading, force || Date().timeIntervalSince(webReadAt) >= 60 else { return }
        let w = webGeneration
        webLoading = true
        defer { if w == webGeneration { webLoading = false } }
        do {
            let snapshot: WebSnapshot = try await request("/web-projects")
            guard connected, w == webGeneration else { return }
            guard snapshot.version == 1 else { throw ConsoleError.message("站点接口版本不匹配") }
            webSnapshot = snapshot
            webError = nil
            webReadAt = Date()
        } catch {
            guard connected, w == webGeneration else { return }
            webSnapshot = nil
            webReadAt = Date()
            webError = "站点状态暂不可读取，请刷新重试。"
        }
    }

    func selectWebProject(_ id: String) async {
        await select(nil)
        tab = "全局"
        webSelection = id
        await refreshWebProjects(force: webError != nil)
    }

    func select(_ id: String?) async {
        webSelection = nil
        selection = id
        clearDetails()
        guard let id else { return }
        tab = "全局"
        focusedJobID = receipts.first { $0.value.agent == id && $0.value.demo == demo }?.key
        await refreshDetail(force: true)
    }

    private func refreshDetail(force: Bool) async {
        guard connected, let agent = selection, force || Date().timeIntervalSince(detailReadAt) >= 30 else { return }
        detailReadAt = Date()
        detailRevision += 1
        let revision = detailRevision
        async let history: Bool = readDetail(agent, "admin/runs", revision) { (value: ListResponse<Job>?) in
            self.runs = value?.items ?? []
        }
        async let events: Void = logs()
        var controlsOK = true
        if canManage && (force || !controlsLoaded) {
            async let a: Bool = readDetail(agent, "admin/actions", revision) { (value: ListResponse<ActionDefinition>?) in
                self.actions = value?.items ?? []
            }
            async let c: Bool = readDetail(agent, "admin/config", revision) { (value: Value?) in self.config = value ?? .null }
            async let r: Bool = readDetail(agent, "admin/resources", revision) { (value: Value?) in self.resources = value ?? .null }
            let loaded = await (a, c, r)
            guard revision == detailRevision else { return }
            controlsOK = loaded.0 && loaded.1 && loaded.2
            controlsLoaded = controlsOK
        }
        let (historyOK, _) = await (history, events)
        guard revision == detailRevision else { return }
        detailError = controlsOK && historyOK ? nil : "部分详情暂不可读取，可点右上角刷新重试。"
    }

    private func readDetail<T: Decodable>(_ agent: String, _ path: String, _ revision: Int,
                                          apply: @MainActor (T?) -> Void) async -> Bool {
        do {
            let value: T = try await request("/agents/\(agent)/\(path)")
            guard connected, revision == detailRevision else { return false }
            apply(value)
            return true
        } catch {
            if connected, revision == detailRevision { apply(nil) }
            return false
        }
    }

    func logs() async {
        guard let agent = selection, connected else { return }
        let level = logLevel
        logRevision += 1
        let revision = logRevision
        do {
            let response: LogResponse = try await request("/agents/\(agent)/logs?level=\(level)")
            guard revision == logRevision, logLevel == level else { return }
            guard response.redacted else { throw ConsoleError.message("缺少脱敏确认") }
            log = response.text
        } catch {
            guard revision == logRevision, logLevel == level else { return }
            log = "脱敏日志暂不可用，请稍后刷新。"
        }
    }

    func openWebsite(_ id: String) {
        switch id {
        case "workshop": workshopPresented = true
        case "auspex": openURL("https://auspex-ai.cn/")
        default: break
        }
    }

    func openJumpServer() {
        openURL("https://jump.example.invalid/luna/?login_to=00000000-0000-0000-0000-000000000001&oid=00000000-0000-0000-0000-000000000002")
    }

    private func openURL(_ address: String) {
        guard let url = URL(string: address) else { return }
        if let chrome = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.google.Chrome") {
            NSWorkspace.shared.open([url], withApplicationAt: chrome, configuration: NSWorkspace.OpenConfiguration())
        } else { NSWorkspace.shared.open(url) }
    }
}

extension ConsoleModel {
    var connectionID: Int { generation }

    private nonisolated static func upload(_ file: URL, payload: Value) throws -> (Data, String) {
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        let limit = 20 * 1024 * 1024
        let attributes = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard attributes.isRegularFile == true, ["pdf", "docx"].contains(file.pathExtension.lowercased()) else {
            throw ConsoleError.message("请选择 PDF 或 DOCX 合同文件")
        }
        guard (attributes.fileSize ?? 0) <= limit else { throw ConsoleError.message("文件不得超过 20 MB") }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        let boundary = "AgentConsole" + UUID().uuidString
        let name = file.lastPathComponent.components(separatedBy: CharacterSet(charactersIn: "\"\r\n")).joined(separator: "_")
        var data = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"args\"\r\n\r\n".utf8)
        data.append(try JSONEncoder().encode(payload))
        data.append(Data("\r\n--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: application/octet-stream\r\n\r\n".utf8))
        var count = 0
        while let chunk = try handle.read(upToCount: 256 * 1024), !chunk.isEmpty {
            count += chunk.count
            guard count <= limit else { throw ConsoleError.message("文件不得超过 20 MB") }
            data.append(chunk)
        }
        data.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return (data, "multipart/form-data; boundary=" + boundary)
    }

    func perform(_ action: ActionDefinition, values: [String: Value], file: URL?, agent: String, connection: Int) async {
        guard generation == connection, selection == agent, canManage, !busy,
              actions.contains(where: { $0.name == action.name && $0.available != false }) else { return }
        busy = true
        defer { if generation == connection { busy = false } }
        let payload = Value.object(values)
        var body: Data?
        var contentType = "application/json"
        if let file {
            do {
                (body, contentType) = try await Task.detached(priority: .userInitiated) {
                    try Self.upload(file, payload: payload)
                }.value
            } catch {
                if generation == connection, selection == agent { self.error = error.localizedDescription }
                return
            }
        }
        guard generation == connection, selection == agent, canManage else { return }
        let id = UUID().uuidString
        let receipt = Receipt(agent: agent, restart: false, demo: demo)
        receipts[id] = receipt
        focusedJobID = id
        currentJob = nil
        result = ""
        do {
            let accepted: Acceptance = try await request("/agents/\(agent)/admin/actions/\(action.name)", method: "POST",
                value: body == nil ? payload : nil, id: id, data: body, contentType: contentType)
            guard generation == connection else { return }
            trackAccepted(accepted, id: id, receipt: receipt)
        } catch {
            if generation == connection { handleSubmissionError(error, id: id, receipt: receipt) }
        }
    }

    func restart(agent: String, connection: Int) async {
        guard generation == connection, canManage, selection == agent, selected?.canRestart == true, !restartPending else { return }
        let id = UUID().uuidString
        let receipt = Receipt(agent: agent, restart: true, demo: demo)
        receipts[id] = receipt
        focusedJobID = id
        result = ""
        currentJob = nil
        do {
            let accepted: Acceptance = try await request("/agents/\(agent)/restart", method: "POST",
                value: .object(["confirm": .bool(true)]), id: id)
            guard generation == connection else { return }
            trackAccepted(accepted, id: id, receipt: receipt)
            notice = "重启请求已提交，正在核验结果。"
        } catch {
            if generation == connection { handleSubmissionError(error, id: id, receipt: receipt) }
        }
    }

    private func trackAccepted(_ accepted: Acceptance, id: String, receipt: Receipt) {
        if accepted.jobId != id {
            receipts.removeValue(forKey: id)
            if focusedJobID == id { focusedJobID = accepted.jobId }
        }
        receipts[accepted.jobId] = receipt
        watchJob(accepted.jobId, receipt)
    }

    private func handleSubmissionError(_ failure: Error, id: String, receipt: Receipt) {
        // A gateway timeout or upstream 5xx can arrive after the business service accepted the write.
        if case ConsoleError.http(let code, _) = failure, (400..<500).contains(code), code != 408 {
            receipts.removeValue(forKey: id)
            error = failure.localizedDescription
            return
        }
        error = "提交状态待核验，将按原编号查询。\n请求编号：\(id)"
        watchJob(id, receipt)
    }

    private func watchJob(_ id: String, _ receipt: Receipt) {
        guard jobTimers[id] == nil else { return }
        let g = generation
        jobTimers[id] = Task { [weak self] in
            for _ in 0..<1800 {
                guard !Task.isCancelled, let self, g == self.generation else { return }
                if self.canManage { await self.pollJob(id, receipt, generation: g) }
                if self.receipts[id] == nil { return }
                try? await Task.sleep(for: .seconds(1))
            }
            guard let self, g == self.generation else { return }
            self.receipts.removeValue(forKey: id)
            self.jobTimers.removeValue(forKey: id)
            self.notice = "未能核验任务回执，请到任务动态或原 Agent 查看。请求编号：\(id)"
        }
    }

    private func pollJob(_ id: String, _ receipt: Receipt, generation g: Int) async {
        let path = receipt.restart ? "/restart-jobs/\(id)" : "/agents/\(receipt.agent)/admin/jobs/\(id)"
        guard let job: Job = try? await request(path), g == generation, canManage else { return }
        let focused = selection == receipt.agent && focusedJobID == id
        if focused { currentJob = job }
        guard ["ok", "warn"].contains(job.state) else { return }
        receipts.removeValue(forKey: id)
        jobTimers.removeValue(forKey: id)
        if receipt.restart {
            notice = job.state == "ok" ? "重启指令已执行，请核验服务连接状态。" : "重启失败或需要核验。"
            await refresh()
        } else if selection == receipt.agent {
            if focused { await readResult(job, agent: receipt.agent) }
            if g == generation, selection == receipt.agent { await refreshDetail(force: true) }
        }
        if generation == g, !demo { notify(id, "操作台任务", job.state == "ok" ? "任务已完成" : "任务失败或需要核验") }
    }

    func showResult(_ job: Job) async {
        guard connected, let agent = selection, job.agentId == nil || job.agentId == agent else { return }
        focusedJobID = job.id
        currentJob = job
        result = ""
        if publicMode { notice = "外网显示任务状态，正文结果请连接 VPN 后查看。"; return }
        guard job.action != nil else { result = "这条记录来自原 Agent，可在原任务中查看处理结果。"; return }
        await readResult(job, agent: agent)
    }

    private func readResult(_ job: Job, agent: String) async {
        let g = generation
        let text: String
        do {
            let value: Value = try await request("/agents/\(agent)/admin/jobs/\(job.id)/result")
            if !value["text"].text.isEmpty { text = value["text"].text }
            else { text = String(decoding: try JSONEncoder().encode(value), as: UTF8.self) }
        } catch ConsoleError.http(410, _) {
            text = ["ok","warn"].contains(job.state) ? "正文已过期或没有可用结果，可在原 Agent 中核验。" : "任务仍在处理中。"
        } catch ConsoleError.http(404, _) {
            text = "未找到这条操作台回执，可在原 Agent 中核验。"
        } catch { text = "结果暂不可读取，请稍后重试。" }
        guard g == generation, canManage, selection == agent, focusedJobID == job.id else { return }
        result = text
    }

    func updateConfig(_ values: [String: Value], agent: String, revision: Value, connection: Int) async throws {
        guard canManage, connection == generation, selection == agent else { throw ConsoleError.message("管理连接或所选 Agent 已改变") }
        let _: Value = try await request("/agents/\(agent)/admin/config", method: "PUT",
            value: .object(["values": .object(values), "revision": revision, "confirm": .bool(true)]), id: UUID().uuidString)
        guard connection == generation, selection == agent else { return }
        notice = "配置已保存，重启服务后生效。"
        await refreshDetail(force: true)
    }

    func latestConfig(agent: String, connection: Int) async throws -> Value {
        guard canManage, generation == connection, selection == agent else { throw ConsoleError.message("管理连接或所选 Agent 已改变") }
        let latest: Value = try await request("/agents/\(agent)/admin/config")
        guard generation == connection, selection == agent else { throw CancellationError() }
        config = latest
        return latest
    }

    func enableNotifications() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    private func checkDisconnectedNotifications() {
        guard !demo else { return }
        for identity in AgentInfo.identities {
            let since = offlineSince[identity.0] ?? Date()
            offlineSince[identity.0] = since
            if Date().timeIntervalSince(since) > 300 {
                notify("offline-" + identity.0, identity.1, "连接中断超过 5 分钟，服务状态待核验")
            }
        }
    }

    private func checkNotifications(_ overview: Overview) {
        guard !demo else { return }
        for agent in overview.agents {
            if agent.state == "off" {
                let since = offlineSince[agent.id] ?? Date()
                offlineSince[agent.id] = since
                if Date().timeIntervalSince(since) > 300 { notify("offline-" + agent.id, agent.name, "已离线超过 5 分钟") }
            } else {
                offlineSince.removeValue(forKey: agent.id)
                notified.remove("offline-" + agent.id)
            }
        }
    }

    private func notify(_ id: String, _ title: String, _ body: String) {
        guard notified.insert(id).inserted else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }
}

func resourceURL(_ path: String) -> URL {
    Bundle.main.resourceURL!.appendingPathComponent("Resources/" + path)
}
