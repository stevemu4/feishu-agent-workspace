import AppKit
import Combine
import SwiftUI
import WebKit

@MainActor final class WorkshopPage: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    #if WORKSHOP_DESIGN_PREVIEW
    nonisolated static let home = URL(string: "http://127.0.0.1:47961/")!
    #if WORKSHOP_DESIGN_QA
    static let storeID = UUID()
    #else
    static let storeID = UUID(uuidString: "948D3519-E84E-4F8B-B994-78F621B382A8")!
    #endif
    #else
    nonisolated static let home = URL(string: "https://linleework.linlee.com.cn/")!
    // This identifier is part of the on-disk format. Keep it across app updates.
    static let storeID = UUID(uuidString: "A788FEBC-CFB3-4569-B136-3CCB3875F48B")!
    #endif

    @Published private(set) var canGoBack = false
    @Published private(set) var isLoading = false
    @Published private(set) var host = ""
    @Published private(set) var loadError: String?
    let desktop: WorkshopDesktop?

    private let homeURL: URL
    private let popupConfiguration: WKWebViewConfiguration?
    private let filePanels: WorkshopFilePanels
    private let downloads: WorkshopDownloads
    private weak var opener: WorkshopPage?
    private var children: [ObjectIdentifier: WorkshopPage] = [:]
    private var popupWindow: NSWindow?
    private var failedURL: URL?

    init(homeURL: URL = WorkshopPage.home, filePanels: WorkshopFilePanels? = nil) {
        self.homeURL = homeURL
        desktop = WorkshopDesktop(home: homeURL)
        popupConfiguration = nil
        let panels = filePanels ?? WorkshopFilePanels()
        self.filePanels = panels
        downloads = WorkshopDownloads(panels: panels)
        super.init()
    }

    private init(opener: WorkshopPage, configuration: WKWebViewConfiguration) {
        self.opener = opener
        desktop = nil
        homeURL = opener.homeURL
        filePanels = opener.filePanels
        popupConfiguration = configuration
        downloads = opener.downloads
        super.init()
    }

    // A detached view keeps its document, frames and editing state when returning to the dashboard.
    private(set) lazy var webView: WKWebView = {
        let config = popupConfiguration ?? WKWebViewConfiguration()
        if popupConfiguration == nil {
            config.websiteDataStore = WKWebsiteDataStore(forIdentifier: Self.storeID)
            desktop?.configure(config)
        }
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        view.publisher(for: \.canGoBack).removeDuplicates().receive(on: RunLoop.main).assign(to: &$canGoBack)
        view.publisher(for: \.isLoading).removeDuplicates().receive(on: RunLoop.main).assign(to: &$isLoading)
        view.publisher(for: \.url).map { $0?.host ?? "" }.removeDuplicates()
            .receive(on: RunLoop.main).assign(to: &$host)
        if popupConfiguration == nil { loadHome(in:view) }
        return view
    }()

    private func loadHome(in view: WKWebView) {
        Task {
            do {
                if homeURL == Self.home { try await LocalWorkshop.shared.start() }
                view.load(URLRequest(url:homeURL))
            } catch { loadError = error.localizedDescription }
        }
    }
    func reload() {
        let retryURL = failedURL
        loadError = nil
        failedURL = nil
        if let retryURL { webView.load(URLRequest(url: retryURL)) }
        else if webView.url != nil { webView.reload() }
        else if popupConfiguration == nil { loadHome(in:webView) }
    }

    private func allows(_ url: URL?, download: Bool = false) -> Bool {
        guard let url else { return false }
        switch url.scheme?.lowercased() {
        case "https": return url.host != nil && url.user == nil && url.password == nil
        case "about": return ["blank", "srcdoc"].contains(url.path)
        case "blob": return true
        case "data": return download
        default:
            return url.scheme == homeURL.scheme && url.host == homeURL.host && url.port == homeURL.port
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard allows(action.request.url, download: action.shouldPerformDownload) else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(action.shouldPerformDownload ? .download : .allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let header = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
        let disposition = header?.components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces).lowercased()
        decisionHandler(disposition == "attachment" || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = downloads
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = downloads
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        desktop?.beganNavigation()
        loadError = nil
        failedURL = nil
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { desktop?.committed(webView) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { desktop?.finished(webView) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationFailed(error as NSError)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationFailed(error as NSError)
    }

    private func navigationFailed(_ error: NSError) {
        // Replaced navigations and navigations handed to WKDownload leave the current page usable.
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
        let url = error.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        failedURL = allows(url) ? url : nil
        loadError = error.localizedDescription
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadError = "工作坊页面已停止响应，可以重新加载。"
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard action.targetFrame == nil, allows(action.request.url) else { return nil }
        // WebKit wires window.opener, postMessage and the auth session to this exact configuration.
        let child = WorkshopPage(opener: self, configuration: configuration)
        let window = NSWindow(contentViewController: NSHostingController(rootView: WorkshopWorkspace(page: child)))
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
        window.title = "营销工作坊 · "+AppIdentity.title
        window.isReleasedWhenClosed = false
        window.delegate = child
        let visibleSize = (webView.window?.screen ?? NSScreen.main)?.visibleFrame.size ?? NSSize(width: 900, height: 700)
        let width = min(visibleSize.width, max(540, CGFloat(windowFeatures.width?.doubleValue ?? 840)))
        let height = min(visibleSize.height - 48, max(400, CGFloat(windowFeatures.height?.doubleValue ?? 700)))
        window.setContentSize(NSSize(width: width, height: height))
        window.center()
        child.popupWindow = window
        children[ObjectIdentifier(child)] = child
        window.makeKeyAndOrderFront(nil)
        return child.webView
    }

    func webViewDidClose(_ webView: WKWebView) { popupWindow?.close() }

    func windowWillClose(_ notification: Notification) {
        for child in Array(children.values) { child.popupWindow?.close() }
        opener?.children.removeValue(forKey: ObjectIdentifier(self))
        popupWindow = nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let window = webView.window else { completionHandler(nil); return }
        filePanels.open(in: window, parameters: parameters, completion: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        dialog(webView, frame: frame, message: message) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        dialog(webView, frame: frame, message: message, cancellable: true, completion: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let input = NSTextField(string: defaultText ?? "")
        input.frame.size = NSSize(width: 280, height: 24)
        dialog(webView, frame: frame, message: prompt, cancellable: true, input: input) { accepted in
            completionHandler(accepted ? input.stringValue : nil)
        }
    }

    private func dialog(_ view: WKWebView, frame: WKFrameInfo, message: String, cancellable: Bool = false,
                        input: NSTextField? = nil, completion: @escaping (Bool) -> Void) {
        guard let window = view.window else { completion(false); return }
        let alert = NSAlert()
        let host = frame.securityOrigin.host
        alert.messageText = host.isEmpty ? "品牌营销工作坊" : host
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        if cancellable { alert.addButton(withTitle: "取消").keyEquivalent = "\u{1b}" }
        if let input {
            alert.accessoryView = input
            alert.window.initialFirstResponder = input
        }
        alert.beginSheetModal(for: window) { response in completion(response == .alertFirstButtonReturn) }
    }
}
