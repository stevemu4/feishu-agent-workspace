import Foundation
import WebKit

enum WorkshopTool: String, CaseIterable, Identifiable {
    case calculator, briefing, copydesk
    var id: Self { self }
    var title: String {
        switch self { case .calculator: return "目标测算"; case .briefing: return "宣讲 PPT"; case .copydesk: return "文案台" }
    }
    var icon: String {
        switch self { case .calculator: return "chart.bar.xaxis"; case .briefing: return "rectangle.on.rectangle.angled"; case .copydesk: return "pencil.and.list.clipboard" }
    }
    var noun: String {
        switch self { case .calculator: return "测算项目"; case .briefing: return "宣讲稿"; case .copydesk: return "文案项目" }
    }
}
struct WorkshopProjectRow: Decodable, Identifiable {
    let id: String
    let name: String
    let detail: String
}
enum WorkshopSessionPhase: String { case loading, signedOut, ready, support }
enum WorkshopPane { case projects, editor, complete, account }

@MainActor final class WorkshopDesktop: NSObject, ObservableObject, WKScriptMessageHandler {
    @Published private(set) var phase: WorkshopSessionPhase = .loading
    @Published private(set) var pane: WorkshopPane = .projects
    @Published private(set) var tool: WorkshopTool = .calculator
    @Published private(set) var projects: [WorkshopProjectRow] = []
    @Published private(set) var linkedID = ""
    @Published private(set) var editorTitle = ""
    @Published private(set) var account = ""
    @Published private(set) var isAdmin = false
    @Published private(set) var busy = false
    @Published var error: String?
    @Published var newProjectForm = false

    private let home: URL
    private let origin: String
    private let world = WKContentWorld.world(name: "AgentConsole.Workshop")
    private weak var web: WKWebView?
    private var generation = 0
    private var operation = 0

    init(home: URL) {
        self.home = home
        var parts = URLComponents(url: home, resolvingAgainstBaseURL: false)!
        parts.path = ""; parts.query = nil; parts.fragment = nil
        origin = parts.string!
    }

    func configure(_ configuration: WKWebViewConfiguration) {
        configuration.userContentController.add(self, contentWorld: world, name: "workshopDesktop")
    }

    private func owns(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == home.scheme && url.host == home.host && url.port == home.port &&
               ["/", "", "/index.html", "/login.html"].contains(url.path)
    }

    func beganNavigation() {
        generation += 1
        operation += 1
        phase = .loading; busy = false; error = nil
        projects = []; account = ""; linkedID = ""; editorTitle = ""; isAdmin = false; newProjectForm = false
    }

    func committed(_ view: WKWebView) {
        web = view
        if !owns(view.url) { phase = .support }
    }

    func finished(_ view: WKWebView) {
        web = view
        guard owns(view.url) else { phase = .support; return }
        let generation = self.generation
        let destination = view.url
        Task {
            do {
                let script = try String(contentsOf: resourceURL("workshop/desktop.js"), encoding: .utf8)
                _ = try await view.callAsyncJavaScript(script, arguments: ["expectedOrigin":origin], in:nil, contentWorld:world)
                guard generation == self.generation else { return }
                if pane == .complete { _ = try await call("chrome", ["full":true]) }
                if pane == .account, let destination, destination == view.url, destination.path == "/login.html",
                   let mode = URLComponents(url:destination,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name == "mode"})?.value,
                   ["register","recover"].contains(mode) {
                    _ = try await call("accountMode", ["register": mode == "register"])
                }
                if phase == .loading {
                    try await Task.sleep(for:.seconds(10))
                    if generation == self.generation && phase == .loading { phase = .support }
                }
            } catch {
                if generation == self.generation { phase = .support }
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let view = web, message.webView === view, message.frameInfo.isMainFrame, owns(view.url),
              owns(message.frameInfo.request.url), let body = message.body as? [String:Any],
              let value = body["phase"] as? String, let next = WorkshopSessionPhase(rawValue:value) else { return }
        let was = phase
        phase = next
        account = body["account"] as? String ?? ""
        linkedID = body["linkedID"] as? String ?? ""
        editorTitle = body["title"] as? String ?? ""
        isAdmin = body["admin"] as? Bool ?? false
        guard next == .ready else {
            projects = []
            if next == .signedOut {
                newProjectForm = false
                if pane == .editor { pane = .projects }
            }
            return
        }
        if pane == .account { pane = .projects }
        let actual = (body["tool"] as? String).flatMap(WorkshopTool.init(rawValue:))
        if pane == .editor, !busy, let actual { tool = actual }
        if was != .ready && pane == .projects {
            showProjects(tool)
        }
    }

    private func call(_ kind: String, _ args: [String:Any] = [:]) async throws -> Any {
        guard let web, owns(web.url) else { throw ConsoleError.message("请先返回工作坊。") }
        let script = """
        if (location.origin !== expected || !globalThis.workshopDesktop) return {error:'工作坊尚未就绪。'};
        try { return {value:await globalThis.workshopDesktop.dispatch(kind, args)} }
        catch (e) { return {error:String(e.message || '操作未完成，请重试。').slice(0,240)} }
        """
        let result = try await web.callAsyncJavaScript(script, arguments:["expected":origin,"kind":kind,"args":args], in:nil, contentWorld:world)
        guard let result = result as? [String:Any] else { throw ConsoleError.message("工作坊响应异常。") }
        if let message = result["error"] as? String { throw ConsoleError.message(message) }
        return result["value"] ?? NSNull()
    }

    private func perform(_ action: @escaping @MainActor (Int) async throws -> Void) {
        operation += 1
        let ticket = operation
        error = nil; busy = true
        Task {
            defer { if ticket == operation { busy = false } }
            do { try await action(ticket) }
            catch { if ticket == operation { self.error = error.localizedDescription } }
        }
    }

    func showProjects(_ selected: WorkshopTool) {
        tool = selected; pane = .projects; projects = []; error = nil
        if phase == .support && !(owns(web?.url) && web?.url?.fragment == "admin") {
            web?.load(URLRequest(url:home)); return
        }
        guard phase == .ready || phase == .support else { return }
        perform { ticket in
            _ = try await self.call("chrome", ["full":false])
            let rows = try await self.call("list", ["tool":selected.rawValue])
            let decoded = try JSONDecoder().decode([WorkshopProjectRow].self, from:JSONSerialization.data(withJSONObject:rows))
            if ticket == self.operation { self.projects = decoded }
        }
    }

    func open(_ project: WorkshopProjectRow) {
        guard phase == .ready, !busy else { return }
        let source = tool
        perform { ticket in
            _ = try await self.call("open", ["tool":source.rawValue,"id":project.id])
            guard ticket == self.operation else { return }
            self.pane = .editor
        }
    }

    func continueCalculator(in destination: WorkshopTool, project: WorkshopProjectRow? = nil) {
        guard phase == .ready, !busy, tool == .calculator, destination != .calculator else { return }
        var args = ["tool":tool.rawValue,"to":destination.rawValue]
        args["id"] = project?.id
        perform { ticket in
            _ = try await self.call("handoff",args)
            guard ticket == self.operation else { return }
            self.tool = destination; self.pane = .editor
        }
    }

    func switchLinkedTool(to destination: WorkshopTool) {
        guard phase == .ready, pane == .editor, !busy, !linkedID.isEmpty, destination != tool else { return }
        let id = linkedID
        let source = tool
        perform { ticket in
            _ = try await self.call("switchLinked", ["tool":source.rawValue, "to":destination.rawValue, "id":id])
            if ticket == self.operation { self.tool = destination }
        }
    }

    func returnToEditor() { error = nil; pane = .editor }

    func requestCreate() {
        error = nil
        if phase == .ready { newProjectForm = true }
    }

    func create(name: String, level: String, tag: String, launch: String) {
        guard !busy, phase == .ready else { return }
        perform { ticket in
            _ = try await self.call("create", ["tool":self.tool.rawValue,"name":name,"level":level,"tag":tag,"launch":launch])
            guard ticket == self.operation else { return }
            self.newProjectForm = false; self.pane = .editor
        }
    }

    func signIn(name: String, password: String) {
        guard let web, owns(web.url), phase == .signedOut, !busy else { return }
        // Credentials travel only to the same-origin account endpoint, in WebKit's cookie store.
        let script = """
        if (location.origin !== expected) return '请返回工作坊后登录。';
        const response = await fetch('/api/auth/login',{method:'POST',mode:'same-origin',credentials:'same-origin',referrerPolicy:'same-origin',
            redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({name,password}),signal:AbortSignal.timeout(30000)});
        const body = await response.json();
        return response.ok ? '' : String(body.error || '登录失败，请检查账号和密码。').slice(0,240);
        """
        perform { ticket in
            let result = try await web.callAsyncJavaScript(script, arguments:["expected":self.origin,"name":name,"password":password], in:nil, contentWorld:self.world)
            guard ticket == self.operation else { return }
            guard let message = result as? String, message.isEmpty else {
                throw ConsoleError.message(result as? String ?? "账号服务暂时不可用。")
            }
            self.pane = .projects
            web.load(URLRequest(url:self.home))
        }
    }

    func accountPage(_ mode: String) {
        guard let web else { return }
        guard ["register","recover","password"].contains(mode) else { return }
        pane = .account; error = nil
        var parts = URLComponents(url:home.appendingPathComponent("login.html"), resolvingAgainstBaseURL:false)!
        parts.queryItems = [URLQueryItem(name:"mode",value:mode)]
        if let url = parts.url { web.load(URLRequest(url:url)) }
    }

    func completeView() {
        pane = .complete; error = nil
        if phase == .ready { Task { _ = try? await call("chrome",["full":true]) } }
    }

    func restore(calculator: Bool = false) {
        guard phase == .ready, !busy else { return }
        pane = .editor
        perform { _ in _ = try await self.call("restore",["tool":self.tool.rawValue,"calculator":calculator]) }
    }

    func returnToProjects() {
        if pane == .account, web?.url?.path == "/login.html" {
            pane = .projects
            web?.load(URLRequest(url:home))
        } else { showProjects(tool) }
    }

    func accountAction(_ kind: String) {
        guard ["admin","theme","logout"].contains(kind) else { return }
        perform { _ in
            if kind == "admin" { self.pane = .complete; _ = try await self.call("chrome",["full":true]) }
            _ = try await self.call(kind)
        }
    }
}
