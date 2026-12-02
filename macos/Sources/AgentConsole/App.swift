import SwiftUI
import AppKit
import CoreText
@main struct AgentConsoleApp:App {
 #if WORKSHOP_DESIGN_PREVIEW
 @StateObject private var model=ConsoleModel(automaticallyRefresh:false)
 #else
 @StateObject private var model=ConsoleModel()
 #endif
 @StateObject private var workshop=WorkshopPage()
 @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
 init(){
  if let files=try? FileManager.default.contentsOfDirectory(at:resourceURL("Fonts"),includingPropertiesForKeys:nil){for f in files where f.pathExtension=="ttf"{CTFontManagerRegisterFontsForURL(f as CFURL,.process,nil)}}
 }
 var body:some Scene {
  Window(AppIdentity.title,id:"main"){ConsoleView(workshop:workshop).environmentObject(model).environment(\.locale, Locale(identifier:"zh-Hans")).preferredColorScheme(.light).onAppear{delegate.model=model; delegate.startDemoOnce()}}.defaultSize(width:1440,height:910).windowStyle(.hiddenTitleBar).commands{CommandGroup(replacing:.newItem){};CommandGroup(after:.appSettings){Button("连接设置…"){model.settings=true}.keyboardShortcut(",")}}
  MenuBarExtra {MenuPanel().environmentObject(model).environment(\.locale, Locale(identifier:"zh-Hans")).preferredColorScheme(.light)}label:{MenuStatusIcon().environmentObject(model)}.menuBarExtraStyle(.window)
 }
}
@MainActor class AppDelegate:NSObject,NSApplicationDelegate {weak var model:ConsoleModel?
 private var didStartDemo = false
 func startDemoOnce() {
    guard !didStartDemo, let model else { return }
    didStartDemo = true
    Task { await model.connect(demonstration:true) }
 }
 func applicationDidFinishLaunching(_ notification:Notification){if let url=Bundle.main.url(forResource:"AppIcon",withExtension:"icns"),let icon=NSImage(contentsOf:url){NSApp.applicationIconImage=icon}};func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool{false};func applicationWillTerminate(_ notification:Notification){model?.disconnect(); LocalWorkshop.shared.stop()}}
struct MenuStatusIcon:View {
 @EnvironmentObject var model:ConsoleModel
 private var severity:String? {guard model.connected else{return nil};return ["off","warn","run"].first{state in model.agents.contains{$0.state==state || (state=="warn" && $0.state=="unknown")}}}
 private static let template:NSImage? = {
  guard let image=NSImage(contentsOf:resourceURL("assets/logo/MenuBarIcon.png")) else{return nil}
  for suffix in ["@2x","@3x"] {if let data=try? Data(contentsOf:resourceURL("assets/logo/MenuBarIcon\(suffix).png")),let representation=NSBitmapImageRep(data:data){representation.size=NSSize(width:18,height:18);image.addRepresentation(representation)}}
  image.size=NSSize(width:18,height:18);image.isTemplate=true;return image
 }()
 var body:some View {ZStack(alignment:.topTrailing){if let image=Self.template {Image(nsImage:image).renderingMode(.template).resizable().frame(width:18,height:18)};if let severity {Image(systemName:"circle.fill").renderingMode(.original).resizable().foregroundStyle(Palette.status(severity)).frame(width:5,height:5).offset(x:2,y:-1)}}.frame(width:20,height:18).opacity(model.connected ? 1:0.45).accessibilityLabel(AppIdentity.title+" · "+(model.connected ? severity.map{["off":"有服务离线","warn":"需留意","run":"有任务在跑"][$0] ?? ""} ?? "全部正常":"未连接"))}
}
struct MenuPanel:View {@EnvironmentObject var model:ConsoleModel;@Environment(\.openWindow) var openWindow;var body:some View{VStack(alignment:.leading,spacing:14){HStack(spacing:10){BrandMark().frame(width:26,height:26);Text(AppIdentity.title).font(sans(16,.bold))};ForEach(model.agents){a in HStack(alignment:.top,spacing:10){StateDot(state:model.connected ? a.state:"off").padding(.top,5);VStack(alignment:.leading,spacing:4){Text(a.name).font(sans(13.5,.semibold));Text(model.connected ? a.headline:"未连接").font(sans(12.5)).foregroundStyle(Palette.muted).lineLimit(2)};Spacer();Text(model.connected ? a.statusLabel:"—").font(sans(12)).foregroundStyle(Palette.muted)}};Divider();Button("打开操作台"){openWindow(id:"main");NSApp.activate(ignoringOtherApps:true)}.buttonStyle(InstrumentButton(primary:true));Button("退出操作台"){NSApp.terminate(nil)}.buttonStyle(.plain)}.padding(20).frame(width:340).background(Palette.body).foregroundStyle(Palette.ink)}}
