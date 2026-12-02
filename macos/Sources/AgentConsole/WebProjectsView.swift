import SwiftUI

struct WebsiteOverviewCard:View {
 @EnvironmentObject var model:ConsoleModel
 let id:String;let name:String;let subtitle:String
 var openTool: ((WorkshopTool) -> Void)? = nil
 var project:WebProject?{model.webSnapshot?.projects.first{$0.id==id}}
 var state:String{project?.state ?? "unknown"}
 var headline:String {
  if model.demo{return "演示环境不读取真实站点"}
  if !model.connected{return "连接后查看状态、任务和运行事件"}
  if model.webError != nil{return "站点状态暂不可读取，点开重试"}
  return project?.headline ?? (model.webLoading ? "正在读取站点状态…":"等待站点状态")
 }
 var body:some View {
  VStack(alignment:.leading,spacing:8){
   HStack(spacing:9){StateDot(state:state);Text(name).font(sans(16,.bold));Text(openTool == nil ? "网站":"工作区").font(sans(10)).foregroundStyle(Palette.muted);Spacer();Text(webState(state)).font(sans(12,.semibold)).padding(.horizontal,10).frame(height:24).background(Palette.well,in:RoundedRectangle(cornerRadius:6))}
   Ruler()
   HStack(alignment:.top,spacing:12){
    Image(systemName:id=="auspex" ? "sparkle.magnifyingglass":"square.grid.2x2").font(.system(size:30,weight:.light)).foregroundStyle(Palette.green).frame(width:48,height:54).background(Palette.well,in:RoundedRectangle(cornerRadius:10))
    VStack(alignment:.leading,spacing:5){Text(headline).font(sans(13.5,.semibold)).lineLimit(2);Text(project.map{"快照 "+webDate($0.observedAt)} ?? subtitle).font(sans(11.5)).foregroundStyle(Palette.muted).lineLimit(1)}
    Spacer(minLength:0)
   }.frame(maxHeight:.infinity,alignment:.center)
   Divider()
   HStack(spacing:7){
    if let openTool {
     ForEach(WorkshopTool.allCases){tool in Button(tool.title){openTool(tool)}.buttonStyle(InstrumentButton()).accessibilityLabel("打开"+tool.title)}
     Spacer(minLength:4)
    } else {
     Text(project.map{"任务记录 \($0.tasks.count) · 事件 \($0.events.count)"} ?? "状态 · 任务 · 运行事件").font(sans(11.5)).foregroundStyle(Palette.muted)
     Spacer(minLength:6)
     Button("打开网站"){model.openWebsite(id)}.buttonStyle(InstrumentButton())
    }
    Button("查看运行"){Task{await model.selectWebProject(id)}}.buttonStyle(InstrumentButton(primary:state=="warn"))
   }
  }.padding(.horizontal,16).padding(.vertical,12).frame(maxWidth:.infinity,maxHeight:.infinity).panel()
 }
}

struct WebProjectsView:View {
 @EnvironmentObject var model:ConsoleModel
 @ViewState private var pane="任务"
 var selected:String{model.webSelection ?? "auspex"}
 var project:WebProject?{model.webSnapshot?.projects.first{$0.id==selected}}
 var body:some View {
  VStack(alignment:.leading,spacing:18){
   HStack(spacing:16){
    Button("← 全局"){model.webSelection=nil}.buttonStyle(InstrumentButton())
    Text(selected=="auspex" ? "AUSPEX":"品牌营销工作坊").font(sans(25,.bold))
    Text("网站运行 · 每分钟更新").foregroundStyle(Palette.muted)
    Spacer()
    ForEach(["auspex","workshop"],id:\.self){id in Button(id=="auspex" ? "AUSPEX":"工作坊"){model.webSelection=id;pane="任务"}.buttonStyle(InstrumentButton(primary:selected==id))}
    Button(selected=="workshop" ? "进入工作坊":"打开网站"){model.openWebsite(selected)}.buttonStyle(InstrumentButton(primary:selected=="workshop"))
    if model.webLoading{ProgressView().controlSize(.small)}
    Button("刷新"){Task{await model.refreshWebProjects(force:true)}}.buttonStyle(InstrumentButton()).disabled(!model.connected || model.demo || model.webLoading)
   }
   if !model.connected {message("登录监控站或连接管理通道后，即可查看站点状态、任务和运行事件。")}
   else if model.demo {message("演示环境不读取真实站点。退出演示并登录监控站后查看实际记录。")}
   else if let error=model.webError {message(error)}
   else if let p=project {details(p)}
   else {message(model.webLoading ? "正在读取站点记录…":"尚未读取站点记录")}
  }.task{await model.refreshWebProjects()}
 }
 func details(_ p:WebProject)->some View {
  VStack(alignment:.leading,spacing:14){
   HStack{Text(p.name).font(sans(20,.bold));Spacer();Text("快照 "+webDate(p.observedAt)).font(mono(12)).foregroundStyle(Palette.muted)}
   Text(p.scope).font(sans(13)).foregroundStyle(Palette.muted).fixedSize(horizontal:false,vertical:true)
   Ruler()
   HStack(alignment:.top,spacing:24){
    VStack(alignment:.leading,spacing:12){Text("运行状态").font(sans(16,.bold));ForEach(Array(p.checks.enumerated()),id:\.offset){_,check in HStack(alignment:.top){Text(check.name).foregroundStyle(Palette.muted);Spacer();Text(["partial","failed","unknown","received","checked","ok","done","running"].contains(check.value) ? webState(check.value):check.value).multilineTextAlignment(.trailing)}}}.frame(width:350)
    Divider()
    VStack(alignment:.leading,spacing:12){
     HStack{ForEach(["任务","运行事件"],id:\.self){title in Button(title){pane=title}.buttonStyle(InstrumentButton(primary:pane==title))};Spacer();Text(pane=="任务" ? "已记录的服务端任务":"脱敏事件摘要").foregroundStyle(Palette.muted)}
     let rows=pane=="任务" ? p.tasks:p.events
     if rows.isEmpty{Text("当前快照没有可展示的记录；数据范围与读取结果见左侧。").foregroundStyle(Palette.muted).padding(.vertical,24)}
     ScrollView{LazyVStack(alignment:.leading,spacing:0){ForEach(rows){row in VStack(alignment:.leading,spacing:8){HStack{Text(row.title).font(sans(15,.semibold));Spacer();HStack(spacing:6){if ["failed","error","http-error","network-error","partial"].contains(row.state){StateDot(state:"warn",size:8)};Text(webState(row.state)).foregroundStyle(Palette.muted)};Text(row.at.map(webDate) ?? "时间未知").font(mono(12)).foregroundStyle(Palette.muted)};Text(row.detail).font(sans(12.5)).foregroundStyle(Palette.muted)}.padding(.vertical,12);Divider()}}}.frame(maxHeight:.infinity)
    }.frame(maxWidth:.infinity)
   }.frame(maxHeight:.infinity,alignment:.top)
  }.padding(22).frame(height:780,alignment:.top).panel()
 }
 func message(_ text:String)->some View{Text(text).foregroundStyle(Palette.muted).padding(24).frame(maxWidth:.infinity,minHeight:160,alignment:.topLeading).panel()}
}
func webState(_ state:String)->String {
 ["received":"已接收","checked":"已检查","ok":"正常","warn":"需留意","off":"未运行","unknown":"待核验","active":"运行中","inactive":"未运行","done":"完成","completed":"完成","running":"运行中","pending":"待处理","partial":"部分完成","failed":"失败","error":"异常","skipped":"已跳过","waiting":"等待","cooldown":"冷却中","response":"模型已响应","http-error":"接口错误","network-error":"网络错误"][state] ?? "待核验"
}
func webDate(_ text:String)->String { ConsoleDates.display(text) ?? "时间未知" }
