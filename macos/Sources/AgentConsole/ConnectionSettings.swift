import SwiftUI

struct ConnectionSettings: View {
    @EnvironmentObject var model: ConsoleModel
    @Environment(\.dismiss) private var dismiss
    let opensManagement: Bool
    var body: some View {
        VStack(alignment:.leading,spacing:16) {
            Label("本机演示环境", systemImage:"desktopcomputer").font(sans(22,.bold))
            Text("四个助手 和站点使用本机示例数据。").font(sans(14))
            Text(model.connectionLabel).font(sans(13)).foregroundStyle(Palette.muted)
            HStack {
                Button(model.connected ? "重连演示" : "连接演示") {
                    Task { await model.connect(demonstration:true) }
                }.buttonStyle(InstrumentButton())
                Spacer()
                Button("完成") { dismiss() }.buttonStyle(InstrumentButton(primary:true))
            }
        }.padding(28).frame(width:360)
    }
}
