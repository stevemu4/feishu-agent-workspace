import SwiftUI
import WebKit

struct WorkshopWorkspace: View {
    @ObservedObject var page: WorkshopPage
    var onReturn: (() -> Void)?

    var body: some View {
        if let desktop = page.desktop, let onReturn {
            WorkshopDeskView(page:page, desk:desktop, onReturn:onReturn)
        } else {
            auxiliaryWindow
        }
    }

    private var auxiliaryWindow: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                if let onReturn {
                    Button(action: onReturn) {
                        Label("返回操作台", systemImage: "chevron.left")
                    }
                    .buttonStyle(InstrumentButton())
                    Divider().frame(height: 18)
                }
                Label("营销工作坊 · "+AppIdentity.version, systemImage: "square.grid.2x2")
                    .font(sans(14, .semibold))
                Spacer()
                Text(page.host).font(sans(12)).foregroundStyle(Palette.muted).lineLimit(1)
                if page.isLoading { ProgressView().controlSize(.small) }
                Button { page.webView.goBack() } label: { Image(systemName: "chevron.backward") }
                    .disabled(!page.canGoBack).help("上一页").accessibilityLabel("上一页")
                Button { page.reload() } label: { Image(systemName: "arrow.clockwise") }
                    .help("重新载入").accessibilityLabel("重新载入")
            }
            .buttonStyle(InstrumentButton())
            .padding(.horizontal, 18).frame(height: 44)
            Divider()
            ZStack {
                WorkshopWebView(page: page)
                if let error = page.loadError {
                    ContentUnavailableView {
                        Label("页面未能打开", systemImage: "network.slash")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("重新加载") { page.reload() }.buttonStyle(InstrumentButton(primary: true))
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Palette.body)
                }
            }
        }
        .background(Palette.body).foregroundStyle(Palette.ink)
    }
}

struct WorkshopWebView: NSViewRepresentable {
    let page: WorkshopPage
    func makeNSView(context: Context) -> WKWebView { page.webView }
    func updateNSView(_ webView: WKWebView, context: Context) {}
}
