import SwiftUI
import UniformTypeIdentifiers

struct ConsoleView:View {
 @EnvironmentObject var model:ConsoleModel
 @StateObject private var layout=StageLayout()
 let workshop:WorkshopPage
 @ViewState private var resetLayoutConfirm=false
 @ViewState private var zoom:CGFloat?;@ViewState private var runFilter="all"
 var body:some View {
  Group {
   if model.workshopPresented {WorkshopWorkspace(page:workshop,onReturn:{model.workshopPresented=false})}
   else {dashboard}
  }
  .frame(minWidth:900,minHeight:580)
  .sheet(isPresented:$model.settings,onDismiss:{model.opensManagementSettings=false}){ConnectionSettings(opensManagement:model.opensManagementSettings)}
  .alert("操作提示",isPresented:Binding(get:{model.error != nil},set:{if !$0{model.error=nil}})){Button("知道了"){model.error=nil}}message:{Text(model.error ?? "")}
 }
 var dashboard:some View {GeometryReader{g in let scale=zoom ?? min(g.size.width/1600,g.size.height/1010)
  ScrollView([.horizontal,.vertical]){ZStack(alignment:.topLeading){Palette.body
   if model.selection==nil && model.webSelection != nil && model.tab=="全局" {WebProjectsView().padding(.top,88).padding(.horizontal,40).frame(width:1600,height:954,alignment:.top)}
   else if model.selection==nil && model.tab=="全局" {overviewStage(scale:scale)}
   else if model.selection != nil {DetailView().id("\(model.connectionID)-\(model.selection ?? "")").padding(.top,84).padding(.horizontal,40).frame(width:1600,height:964,alignment:.top)}
   else {history.padding(.top,96).padding(.horizontal,40).frame(width:1600,height:964,alignment:.top)}
   topbar.frame(width:1600,height:68)
   footer.frame(width:1600,height:46).offset(y:964)
  }.frame(width:1600,height:1010).scaleEffect(scale,anchor:.topLeading).frame(width:1600*scale,height:1010*scale,alignment:.topLeading)}
 }.background(Palette.body).foregroundStyle(Palette.ink).font(sans(13.5)).frame(minWidth:900,minHeight:580)
 .overlay(alignment:.bottom){if let notice=model.notice {HStack{Text(notice);Button("知道了"){model.notice=nil}}.padding(16).background(Palette.panel,in:RoundedRectangle(cornerRadius:12)).padding(.bottom,55)}}
 .confirmationDialog("恢复默认布局？",isPresented:$resetLayoutConfirm,titleVisibility:.visible){Button("恢复默认布局"){layout.reset()};Button("取消",role:.cancel){}}message:{Text("所有卡片将回到初始位置；不会改变任何服务或任务。 ")}
 }
 var topbar:some View {HStack(spacing:18){BrandMark().frame(width:30,height:30).shadow(color:.black.opacity(0.08),radius:2,x:0,y:1);Text(AppIdentity.title).font(sans(22,.bold));Text("运维看板").foregroundStyle(Palette.muted);Spacer(minLength:20)
  HStack(spacing:0){ForEach(["全局","任务动态","操作记录"],id:\.self){title in Button{Task{model.tab=title;model.historyError=nil;await model.select(nil);await model.refresh()}}label:{Text(title).font(sans(14,.semibold)).foregroundStyle(model.tab==title ? Palette.green:Palette.muted).frame(width:92,height:40).background(model.tab==title ? Palette.panel:Palette.well,in:RoundedRectangle(cornerRadius:9)).overlay(alignment:.bottom){if model.tab==title{Palette.green.frame(height:2).padding(.horizontal,10)}}}.buttonStyle(.plain)}}.padding(4).background(Palette.well,in:RoundedRectangle(cornerRadius:13))
  Button { model.openWebsite("workshop") } label: {
   Label("营销工作坊",systemImage:"square.grid.2x2")
  }.buttonStyle(InstrumentButton()).accessibilityLabel("营销工作坊")
  Spacer(minLength:10)
  HStack(spacing:16){Text("助手").font(sans(11)).foregroundStyle(Palette.muted);stat("运行中","running",Palette.orange);stat("排队","queued",Palette.ink);stat("需留意","attention",Palette.muted);stat("今日完成","completed",Palette.ink)}
  Button{model.settings=true}label:{HStack(spacing:6){StateDot(state:model.connected ? "ok":"off");Text(model.demo ? "演示环境":model.connected ? (model.publicMode ? "外网只读已连":"JumpServer 已连"):model.needsLogin ? (model.publicMode ? "登录监控站":"需重新登录"):"未连接").font(sans(12.5))}.padding(.horizontal,12).frame(height:30).background(Palette.well,in:Capsule())}.buttonStyle(.plain)
  TimelineView(.periodic(from:.now,by:1)){v in VStack(spacing:0){Text(beijing(v.date,"HH:mm:ss")).font(mono(21).weight(.semibold));Text("北京时间 · "+beijing(v.date,"MM/dd EEE")).font(sans(10)).foregroundStyle(Palette.muted)}}
  Button{Task{await model.refresh(force:true)}}label:{Image(systemName:"arrow.clockwise")}.buttonStyle(InstrumentButton()).help("刷新当前页面").accessibilityLabel("刷新当前页面")
 }.padding(.horizontal,28).background(Palette.body).overlay(alignment:.bottom){Palette.rule.frame(height:1)}}
 func stat(_ title:String,_ key:String,_ color:Color)->some View{HStack(spacing:5){Text(title).foregroundStyle(Palette.muted);Text(model.connected ? model.overview?.stats[key].text ?? "—":"—").font(mono(14).weight(.semibold)).foregroundStyle(color)}}
 func changeZoom(_ delta:CGFloat,_ scale:CGFloat){zoom=min(2,max(0.5,scale+delta))}
 func hubAction(_ id:String,_ scale:CGFloat){
  if StageCard.agents.contains(id){Task{await model.select(id)};return}
  if id=="workshop"{model.openWebsite(id);return}
  if id=="auspex"{Task{await model.selectWebProject(id)};return}
  switch id {
  case "tasks","audit":Task{model.tab=id=="tasks" ? "任务动态":"操作记录";model.historyError=nil;await model.select(nil);await model.refresh()}
  case "settings":model.settings=true
  case "refresh":Task{await model.refresh(force:true)}
  case "minus":changeZoom(-0.1,scale)
  case "plus":changeZoom(0.1,scale)
  case "fit":zoom=nil
  case "lock":layout.locked.toggle()
  case "reset":resetLayoutConfirm=true
  default:break
  }
 }
 private static let stageImage=NSImage(contentsOf:resourceURL("assets/stage-interactive.svg"))
 func overviewStage(scale:CGFloat)->some View {ZStack(alignment:.topLeading){
  if let img=Self.stageImage{Image(nsImage:img).resizable().frame(width:1600,height:1010).allowsHitTesting(false).accessibilityHidden(true)}
  StageConnections(layout:layout)
  HubControls(layout:layout){hubAction($0,scale)}
  ForEach(Array(model.agents.enumerated()),id:\.element.id){index,a in
   MovableStageCard(layout:layout,id:"trigger-"+a.id,title:a.name+"自动化"){TriggerPanel(agent:a){Task{await model.select(a.id)}}}
   MovableStageCard(layout:layout,id:"agent-"+a.id,title:a.name){AgentCard(agent:a,open:{Task{await model.select(a.id)}})}
   Circle().fill(Palette.status(a.state)).frame(width:6,height:6).offset(x:[840.9,849.6,858.2,866.9][index],y:[644.0,649,654,659][index]).allowsHitTesting(false)
  }
  MovableStageCard(layout:layout,id:"web-auspex",title:"AUSPEX"){WebsiteOverviewCard(id:"auspex",name:"AUSPEX",subtitle:"营销案例库")}
  MovableStageCard(layout:layout,id:"web-workshop",title:"品牌营销工作坊"){
   WebsiteOverviewCard(id:"workshop",name:"品牌营销工作坊",subtitle:"测算 · 宣讲 · 文案",openTool:{ tool in
    workshop.desktop?.showProjects(tool)
    model.openWebsite("workshop")
   })
  }
  Tag(title:"飞书事件").offset(x:612,y:419).allowsHitTesting(false);Tag(title:"控制网关").offset(x:960,y:330).allowsHitTesting(false)
  HStack(spacing:14){Button("−"){changeZoom(-0.1,scale)};Text(String(Int((scale*100).rounded()))+"%").font(mono(13));Button("+"){changeZoom(0.1,scale)};Divider().frame(height:16);Button("全貌"){zoom=nil};Divider().frame(height:16);Button{layout.locked.toggle()}label:{Image(systemName:layout.locked ? "lock.fill":"lock.open")}.help(layout.locked ? "解锁卡片布局":"锁定卡片布局").accessibilityLabel(layout.locked ? "解锁布局":"锁定布局");Button("恢复布局"){resetLayoutConfirm=true}}
   .buttonStyle(.plain).padding(.horizontal,16).frame(width:370,height:34).panel(9).offset(x:40,y:80).zIndex(1000)
  Text(layout.locked ? "布局已锁定":"拖动卡片标题栏调整位置 · 自动保存").font(sans(11.5)).foregroundStyle(Palette.muted).offset(x:430,y:90).allowsHitTesting(false).zIndex(1000)
  if !model.connected {VStack(alignment:.leading,spacing:12){Text(model.demo ? "演示服务连接中":"连接助手服务").font(sans(20,.bold));Text(model.connectionLabel).foregroundStyle(Palette.muted);HStack{Button("连接设置"){model.settings=true}.buttonStyle(InstrumentButton(primary:true));Button("体验演示"){Task{await model.connect(demonstration:true)}}.buttonStyle(InstrumentButton())};Text(model.publicMode ? "登录监控站即可查看，无需公司 VPN。":"演示使用示例数据，不连接飞书或模型。").font(sans(12)).foregroundStyle(Palette.muted)}.padding(22).frame(width:470,alignment:.leading).panel().offset(x:612,y:130).zIndex(50)}
 }.frame(width:1600,height:1010).coordinateSpace(name:"consoleStage")}
 var footer:some View{HStack(spacing:24){Text("助手  4");Text("网站  2");Text("自动化  "+(model.connected && model.agents.allSatisfy(\.reachable) ? String(model.agents.reduce(0){$0+$1.automations.count}):"—"));Text("服务器  \(model.connected ? "1":"—")");Divider().frame(height:16);Label("有事才触发",systemImage:"bolt");Label("定时",systemImage:"clock");Label("操作台手动",systemImage:"play");ForEach([("run","运行中"),("ok","今天做完"),("off","今天还没"),("warn","需留意")],id:\.0){s in HStack{StateDot(state:s.0);Text(s.1)}};Spacer();Text(model.demo ? "示例数据 · 不连接真实服务":"行尾数字是今日完成")}.font(sans(12.5)).foregroundStyle(Palette.muted).padding(.horizontal,28).background(Palette.body).overlay(alignment:.top){Palette.rule.frame(height:1)}}
 var history:some View{VStack(alignment:.leading,spacing:20){HStack{Text(model.tab).font(sans(26,.bold));Spacer();Picker("助手",selection:$runFilter){Text("全部助手").tag("all");ForEach(model.agents){a in Text(a.name).tag(a.id)}}.frame(width:220)};Ruler();if !model.connected{Text("连接后查看记录").foregroundStyle(Palette.muted)}else if let error=model.historyError{Text(error).foregroundStyle(Palette.muted)}else if model.tab=="任务动态"{ScrollView{LazyVStack(spacing:0){ForEach(model.allRuns.filter{runFilter=="all" || $0.agentId==runFilter}){j in Button{Task{await model.select(j.agentId);await model.showResult(j)}}label:{RunRow(job:j)}.buttonStyle(.plain);Divider()}}}}else if model.publicMode {Text("管理操作记录请连接 VPN 后查看。").foregroundStyle(Palette.muted)}else{ScrollView{LazyVStack(alignment:.leading,spacing:0){ForEach(model.audits.filter{runFilter=="all" || $0.agentId==runFilter}){a in HStack{Text(timeText(a.at)).font(mono());Text(ConsoleLabels.agent(a.agentId)).frame(width:90);Text(ConsoleLabels.action(a.action));Spacer();Text(ConsoleLabels.phase(a.phase)).foregroundStyle(Palette.muted)}.padding(.vertical,14);Divider()}}}}}.padding(24).frame(height:820,alignment:.top).panel()}
}
struct TriggerPanel:View {let agent:AgentInfo;let open:()->Void;var body:some View{VStack(spacing:2){HStack{Tag(title:agent.name);Spacer();Text((agent.reachable ? String(agent.automations.count) : "—")+" 件自动化").foregroundStyle(Palette.muted)}.frame(height:30);Ruler();ScrollView{VStack(spacing:0){ForEach(agent.automations){a in Button(action:open){HStack(spacing:14){StateDot(state:a.state);Text(a.name).font(sans(13.5,.semibold)).frame(width:114,alignment:.leading);Image(systemName:a.trigger=="schedule" ? "clock":a.trigger=="manual" ? "play":"bolt").foregroundStyle(Palette.muted);Text(a.condition).lineLimit(1).foregroundStyle(Palette.muted);Spacer(minLength:0);Text(a.todayCount.map{$0==0 ? "":String($0)} ?? "—").font(mono());Text(a.model ?? "—").font(mono(11.5)).foregroundStyle(Palette.muted).frame(width:80,alignment:.trailing)}.frame(height:26)}.buttonStyle(.plain);Divider()};if agent.automations.isEmpty{Text("—").foregroundStyle(Palette.muted).frame(maxWidth:.infinity,alignment:.leading).frame(height:28)}}}.scrollIndicators(.hidden)}.padding(.horizontal,16).padding(.vertical,12).panel().clipped()}}
struct AgentCard:View {@EnvironmentObject var model:ConsoleModel;let agent:AgentInfo;let open:()->Void;var body:some View{VStack(spacing:6){HStack{StateDot(state:agent.state);Text(agent.name).font(sans(16,.bold));Spacer();StatusBadge(agent:agent)}.frame(height:28);Ruler();HStack(spacing:12){Machine(kind:agent.machine,state:agent.state).frame(width:112,height:96);VStack(alignment:.leading,spacing:8){Text(agent.headline).font(sans(14,.bold)).lineLimit(1);Text(agent.detail).font(sans(12.5)).foregroundStyle(Palette.muted).lineLimit(1);HStack{HStack(spacing:4){ForEach(0..<min(agent.completed ?? 0,12),id:\.self){_ in Circle().stroke(Palette.green,lineWidth:1.5).frame(width:10,height:10)};if agent.state=="run"{StateDot(state:"run",size:11)};Spacer(minLength:0)}.padding(.horizontal,6).frame(height:20).background(Palette.well,in:Capsule());Text("今日完成 \(agent.completed.map(String.init) ?? "—")").font(sans(12)).fixedSize()}}};Divider();HStack{Text(agent.name+"服务").help(agent.unit).font(mono(10.5)).foregroundStyle(Palette.muted).lineLimit(1);Spacer();Button("日志",action:open).buttonStyle(InstrumentButton());Button(model.publicMode ? "查看任务":["consumer":"立即生成","project":"跑一次汇总","contract":"拖入合同","meeting":"处理会议"][agent.id] ?? "打开",action:open).buttonStyle(InstrumentButton(primary:agent.state=="run" || agent.state=="warn")).disabled(!agent.reachable)}}.padding(.horizontal,16).padding(.vertical,12).panel()}}
struct RunRow:View {let job:Job;var body:some View{HStack(spacing:12){Text(timeText(job.createdAt)).font(mono(11)).foregroundStyle(Palette.muted).frame(width:126,alignment:.leading);Text(job.title).font(sans(13.5,.semibold)).lineLimit(1);Spacer();Text(ConsoleLabels.source(job.source)).foregroundStyle(Palette.muted);StateDot(state:job.state);Text(ConsoleLabels.jobState(job.state))}.padding(.vertical,13).contentShape(Rectangle())}}
