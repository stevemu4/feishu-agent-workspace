import SwiftUI
import AppKit
// Explicit property-wrapper alias also supports CLT SDKs without the SwiftUI macro plugin.
typealias ViewState<Value> = SwiftUI.State<Value>
enum Palette {
 static let body=Color(hex:0xefece4),panel=Color(hex:0xf9f7f2),well=Color(hex:0xe6e2d8),ink=Color(hex:0x2b2a27),muted=Color(hex:0x6c6961),rule=Color(hex:0xd8d4c9),green=Color(hex:0x317a31),orange=Color(hex:0xef5b2a),yellow=Color(hex:0xf0b522),gray=Color(hex:0xa19d93)
 static func status(_ s:String)->Color {switch s{case "ok":return green;case "run":return orange;case "warn":return yellow;default:return gray}}
}
extension Color {init(hex:UInt){self.init(red:Double((hex>>16)&255)/255,green:Double((hex>>8)&255)/255,blue:Double(hex&255)/255)}}
func sans(_ size:CGFloat,_ weight:Font.Weight = .regular)->Font {.custom("SchibstedGrotesk-Regular",size:size).weight(weight)}
func mono(_ size:CGFloat=12)->Font {.custom("IBMPlexMono",size:size)}
struct BrandMark:View {
 private static let image=NSImage(contentsOf:resourceURL("assets/logo/mark-dial.svg"))
 var body:some View {if let image=Self.image {Image(nsImage:image).resizable().aspectRatio(contentMode:.fit).accessibilityHidden(true)}}
}
struct Panel:ViewModifier {var radius:CGFloat=18;func body(content:Content)->some View{content.background(RoundedRectangle(cornerRadius:radius).fill(Palette.panel.shadow(.inner(color:.white.opacity(0.95),radius:1,x:0,y:1)))).overlay(RoundedRectangle(cornerRadius:radius).stroke(Palette.rule,lineWidth:1)).shadow(color:Color(hex:0x463c28).opacity(0.08),radius:6,x:0,y:4)}}
extension View {func panel(_ radius:CGFloat=18)->some View{modifier(Panel(radius:radius))}}
struct InstrumentButton:ButtonStyle {@Environment(\.isEnabled) private var isEnabled;var primary=false;func makeBody(configuration:Configuration)->some View{configuration.label.font(sans(13.5,.semibold)).foregroundStyle(primary ? .white:Palette.ink).padding(.horizontal,16).frame(height:36).background(primary ? Palette.green:configuration.isPressed ? Palette.well:Palette.panel,in:Capsule()).overlay(Capsule().stroke(Palette.rule.opacity(primary ? 0:1),lineWidth:1)).shadow(color:.black.opacity(configuration.isPressed ? 0:0.08),radius:2,x:0,y:1).scaleEffect(configuration.isPressed ? 0.98:1).opacity(isEnabled ? 1:0.45)}}
struct Ruler:View {var body:some View{Canvas{c,s in for i in stride(from:CGFloat(0),to:s.width,by:6){var p=Path();p.move(to:CGPoint(x:i,y:9));p.addLine(to:CGPoint(x:i,y:i.truncatingRemainder(dividingBy:30)==0 ? 1:5));c.stroke(p,with:.color(i.truncatingRemainder(dividingBy:30)==0 ? Color(hex:0xb9b4a8):Palette.rule),lineWidth:1)}}.frame(height:9).overlay(alignment:.bottom){Palette.rule.frame(height:1)}}}
struct Tag:View {let title:String;var body:some View{HStack(spacing:6){Text("·").foregroundStyle(Palette.green);Text(title);Text("·").foregroundStyle(Palette.green)}.font(mono(12).weight(.semibold)).padding(.horizontal,9).padding(.vertical,4).background(Palette.panel,in:RoundedRectangle(cornerRadius:7)).overlay(RoundedRectangle(cornerRadius:7).stroke(Palette.rule))}}
struct StateDot:View {let state:String;var size:CGFloat=9;@Environment(\.accessibilityReduceMotion) var reduce;@ViewState private var pulse=false;var body:some View{ZStack{if state=="run" && !reduce{Circle().stroke(Palette.orange.opacity(pulse ? 0:0.6),lineWidth:1).frame(width:size+7,height:size+7).scaleEffect(pulse ? 1.5:0.8).animation(.easeOut(duration:1.8).repeatForever(autoreverses:false),value:pulse)};Circle().fill(state=="off" || state=="warn" ? Color.clear:Palette.status(state));if state=="warn" {Rectangle().fill(Palette.yellow).frame(width:size/2,height:size).frame(width:size,height:size,alignment:.leading).clipShape(Circle())};Circle().stroke(Palette.status(state),lineWidth:1.2)}.frame(width:size,height:size).onAppear{pulse=true}.accessibilityLabel(["ok":"就绪","run":"运行中","off":"未运行","warn":"需留意"][state] ?? "状态未知")}}
struct Machine: View {
 let kind: String
 let state: String
 private static let images = NSCache<NSString, NSImage>()

 private var image: NSImage? {
  guard ["daily", "project", "contract", "meeting"].contains(kind) else { return nil }
  let variant = ["ok", "off", "run", "warn"].contains(state) ? state : "off"
  let name = kind + "-" + variant
  if let cached = Self.images.object(forKey: name as NSString) { return cached }
  guard let loaded = NSImage(contentsOf: resourceURL("assets/machines/" + name + ".svg")) else { return nil }
  Self.images.setObject(loaded, forKey: name as NSString)
  return loaded
 }

 var body: some View {
  if let image { Image(nsImage: image).resizable().aspectRatio(contentMode: .fit).accessibilityHidden(true) }
 }
}
struct StatusBadge:View {let agent:AgentInfo;var body:some View{Text(agent.statusLabel).font(sans(12.5,.semibold)).foregroundStyle(agent.state=="run" ? .white:Palette.ink).padding(.horizontal,10).frame(height:24).background(agent.state=="run" ? Palette.orange:agent.state=="warn" ? Palette.yellow:Palette.well,in:RoundedRectangle(cornerRadius:6))}}
