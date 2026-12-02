import SwiftUI

struct MovableStageCard<Content:View>:View {
 @ObservedObject var layout:StageLayout
 let id:String
 let title:String
 @ViewBuilder let content:()->Content
 @ViewState private var origin:CGPoint?
 @ViewState private var hovering=false
 var body:some View {
  let spec=StageCard.spec(id),p=layout.position(id)
  content().frame(width:spec.size.width,height:spec.size.height)
   .overlay(alignment:.top){
    Rectangle().fill(Color.white.opacity(0.001)).frame(height:43).contentShape(Rectangle())
     .overlay(alignment:.top){Capsule().fill(Palette.muted.opacity(hovering || origin != nil ? 0.6:0.18)).frame(width:24,height:3).padding(.top,4).allowsHitTesting(false)}
     .onHover{hovering=$0}
     .help("拖动「"+title+"」标题栏调整位置；位置自动保存")
     .accessibilityLabel("拖动卡片："+title)
     .gesture(DragGesture(minimumDistance:4,coordinateSpace:.named("consoleStage"))
      .onChanged{value in
       if origin==nil{origin=layout.position(id);layout.raise(id)}
       guard let start=origin else{return}
       layout.move(id,to:CGPoint(x:start.x+value.translation.width,y:start.y+value.translation.height))
      }
      .onEnded{_ in origin=nil;layout.save()})
     .simultaneousGesture(TapGesture().onEnded{layout.raise(id)})
     .allowsHitTesting(!layout.locked)
   }
   .overlay{RoundedRectangle(cornerRadius:18).stroke(Palette.green.opacity(origin != nil ? 0.6:0),lineWidth:1.5).allowsHitTesting(false)}
   .offset(x:p.x,y:p.y).zIndex(layout.depth(id))
 }
}

struct StageConnections:View {
 @ObservedObject var layout:StageLayout
 var body:some View {Canvas{context,_ in
  func pipe(_ points:[CGPoint]){
   var path=Path();path.addLines(points)
   context.stroke(path,with:.color(Color(hex:0x55524b)),style:StrokeStyle(lineWidth:6,lineCap:.round,lineJoin:.round))
   context.stroke(path,with:.color(Palette.panel),style:StrokeStyle(lineWidth:4,lineCap:.round,lineJoin:.round))
  }
  for (i,id) in StageCard.agents.enumerated(){
   let trigger=layout.frame("trigger-"+id)
   let edge=trigger.midX<767 ? trigger.maxX:trigger.minX
   let bus=edge<767 ? edge+24:edge-24
   pipe([CGPoint(x:767.7,y:427),CGPoint(x:bus,y:521.5),CGPoint(x:bus,y:trigger.midY),CGPoint(x:edge,y:trigger.midY)])
   let card=layout.frame("agent-"+id)
   let port=[CGPoint(x:887.2,y:576),CGPoint(x:916.7,y:593),CGPoint(x:935.7,y:632),CGPoint(x:902.8,y:665)][i]
   let target=CGPoint(x:card.midX>port.x ? card.minX:card.maxX,y:card.minY+112)
   pipe([port,CGPoint(x:port.x,y:target.y),target])
  }
 }.frame(width:1600,height:1010).allowsHitTesting(false).accessibilityHidden(true)}
}

struct HubKey:Identifiable {
 let id:String;let title:String;let glyph:String;let column:Int;let row:Int
 var center:CGPoint{let x=Double(37+24*column),y=Double(124+24*row);return CGPoint(x:811+0.9*x-0.9*y,y:407+0.5*x+0.5*y)}
 static let all:[HubKey] = [
  .init(id:"consumer",title:"消费日报",glyph:"日",column:0,row:0),
  .init(id:"project",title:"项目管理",glyph:"项",column:1,row:0),
  .init(id:"contract",title:"合同审阅",glyph:"合",column:2,row:0),
  .init(id:"meeting",title:"会议纪要",glyph:"会",column:3,row:0),
  .init(id:"tasks",title:"任务动态",glyph:"任",column:4,row:0),
  .init(id:"auspex",title:"AUSPEX",glyph:"A",column:0,row:1),
  .init(id:"workshop",title:"品牌营销工作坊",glyph:"工",column:1,row:1),
  .init(id:"audit",title:"操作记录",glyph:"录",column:2,row:1),
  .init(id:"refresh",title:"刷新状态",glyph:"↻",column:3,row:1),
  .init(id:"settings",title:"连接设置",glyph:"连",column:4,row:1),
  .init(id:"minus",title:"缩小画布",glyph:"−",column:0,row:2),
  .init(id:"plus",title:"放大画布",glyph:"+",column:1,row:2),
  .init(id:"fit",title:"显示全貌",glyph:"全",column:2,row:2),
  .init(id:"lock",title:"锁定 / 解锁布局",glyph:"锁",column:3,row:2),
  .init(id:"reset",title:"恢复默认布局",glyph:"复",column:4,row:2)
 ]
}
struct HubKeyStyle:ButtonStyle {
 let color:Color;let hover:Bool
 func makeBody(configuration:Configuration)->some View {
  configuration.label.font(sans(6.5,.bold)).foregroundStyle(Palette.ink)
   .frame(width:21,height:12)
   .background(Ellipse().fill(color))
   .overlay(Ellipse().stroke(hover ? Palette.green:Color(hex:0x55524b),lineWidth:hover ? 1.4:0.8))
   .shadow(color:.black.opacity(0.13),radius:0,x:0,y:configuration.isPressed ? 0:2)
   .offset(y:configuration.isPressed ? 2:0)
   .frame(width:26,height:20).contentShape(Ellipse())
 }
}
struct HubControls:View {
 @EnvironmentObject var model:ConsoleModel
 @ObservedObject var layout:StageLayout
 let activate:(String)->Void
 @ViewState private var hover:String?
 func color(_ id:String)->Color {
  if let a=model.agents.first(where:{$0.id==id}){return Palette.status(a.state).opacity(0.6)}
  if let p=model.webSnapshot?.projects.first(where:{$0.id==id}){return Palette.status(p.state).opacity(0.6)}
  if id=="lock",layout.locked{return Palette.green.opacity(0.6)}
  return Palette.panel
 }
 var body:some View {ZStack(alignment:.topLeading){
  ForEach(HubKey.all){key in Button{activate(key.id)}label:{Text(key.glyph)}
   .buttonStyle(HubKeyStyle(color:color(key.id),hover:hover==key.id))
   .accessibilityLabel("控制台："+key.title).help(key.title)
   .onHover{hover=$0 ? key.id:nil}
   .offset(x:key.center.x-13,y:key.center.y-10)
  }
  Button{activate("refresh")}label:{Ellipse().fill(Color.white.opacity(0.001)).overlay(Ellipse().stroke(Palette.green.opacity(hover=="dial" ? 0.8:0),lineWidth:1.5))}
   .buttonStyle(.plain).frame(width:44,height:25).offset(x:820.5,y:563)
   .accessibilityLabel("控制台旋钮：刷新状态").help("刷新 Agent 和网站状态")
   .onHover{hover=$0 ? "dial":nil}
  if let id=hover {Text(id=="dial" ? "刷新状态":HubKey.all.first{$0.id==id}?.title ?? "")
   .font(sans(12,.semibold)).padding(.horizontal,12).padding(.vertical,6).background(Palette.panel,in:Capsule()).overlay(Capsule().stroke(Palette.rule)).fixedSize().offset(x:690,y:442).allowsHitTesting(false)}
 }.frame(width:1600,height:1010,alignment:.topLeading)}
}
