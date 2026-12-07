import SwiftUI
import UniformTypeIdentifiers
struct DetailView:View {
 @EnvironmentObject var model:ConsoleModel
 @ViewState var chosen="";@ViewState var values:[String:Value]=[:];@ViewState var preview=true;@ViewState var file:URL?;@ViewState var importer=false;@ViewState var confirming=false;@ViewState var restartConfirm=false;@ViewState var configSheet=false
 var action:ActionDefinition?{model.actions.first{$0.name==chosen} ?? model.actions.first}
 var body:some View {VStack(spacing:18){if let agent=model.selected{
  HStack(spacing:16){Button("← 全局"){Task{await model.select(nil)}}.buttonStyle(InstrumentButton());Text(agent.name).font(sans(26,.bold));StatusBadge(agent:agent);Spacer();Button("查看配置"){configSheet=true}.buttonStyle(InstrumentButton()).disabled(!model.canManage || model.config == .null);Button("重启服务"){restartConfirm=true}.buttonStyle(InstrumentButton()).disabled(!model.canManage || !agent.canRestart || model.restartPending)}.frame(height:38)
  HStack(alignment:.top,spacing:20){specifications(agent).frame(width:400,height:760);actionPanel.frame(width:520,height:760);activityPanel.frame(width:560,height:760)}
 }}.onChange(of:model.actions.map(\.name),initial:true){_,_ in resetAction()}.onChange(of:chosen){_,_ in resetValues()}
 .fileImporter(isPresented:$importer,allowedContentTypes:[.pdf,UTType(filenameExtension:"docx") ?? .data]){r in if case .success(let u)=r{file=u}}
 .confirmationDialog("确认执行",isPresented:$confirming,titleVisibility:.visible){Button(action?.label ?? "执行"){submit()};Button("取消",role:.cancel){}}message:{Text(confirmationText)}
 .confirmationDialog("重启服务",isPresented:$restartConfirm,titleVisibility:.visible){Button("重启 \(model.selected?.name ?? "")"){if let agent=model.selection{let connection=model.connectionID;Task{await model.restart(agent:agent,connection:connection)}}};Button("取消",role:.cancel){}}message:{Text("服务会短暂离线，正在处理的任务可能中断。目标：\(model.selected?.name ?? "")")}
 .sheet(isPresented:$configSheet){if let agent=model.selection{ConfigEditor(agent:agent,connection:model.connectionID,snapshot:model.config)}}
 }
 func resetAction(){chosen=model.actions.first?.name ?? "";resetValues()}
 func resetValues(){values=[:];for(k,v) in action?.schema["properties"].object ?? [:] {if v["default"] != .null{values[k]=v["default"]}else if v["type"].text=="boolean"{values[k] = .bool(false)}else{values[k] = .string("")}};preview=action?.preview ?? true;file=nil}
 var confirmationText:String{let fields=values.filter{!["confirm","preview"].contains($0.key)}.sorted{$0.key<$1.key}.map{key,value in let field=action?.schema["properties"][key] ?? .null;let label=field["label"].text;let display=field["enumLabels"][value.text].text;return (label.isEmpty ? key:label)+"："+(display.isEmpty ? ConsoleLabels.fieldValue(String(value.text.prefix(120)),key:key):display)}.joined(separator:"\n");return "助手：\(model.selected?.name ?? "")\n动作：\(action?.label ?? "")\n\(fields)\n\(action?.description ?? "")\n会执行正式操作；发送对象以服务器已核验的配置为准。"}
 func submit(){guard let action,let agent=model.selection else{return};let connection=model.connectionID;let upload=file;var args=values;args["preview"] = .bool(preview);args["confirm"] = .bool(!preview);Task{await model.perform(action,values:args,file:upload,agent:agent,connection:connection)}}
 func specifications(_ a:AgentInfo)->some View{VStack(alignment:.leading,spacing:12){Tag(title:"机器");Ruler();Machine(kind:a.machine,state:a.state).frame(height:270).frame(maxWidth:.infinity);spec("服务",a.name+"服务").help(a.unit);spec("进程",a.systemd?["MainPID"] ?? "—");spec("重启次数",a.systemd?["NRestarts"] ?? "—");spec("飞书长连接",a.connection=="connected" ? "已连接":a.connection=="disconnected" ? "已断开":"未知");spec("模型",a.model ?? "—");spec("今日完成",a.completed.map(String.init) ?? "—");spec("发送方式",a.id=="meeting" ? "仅本人私聊 · 纯文本":"由动作确认框确定");Spacer();Text(model.publicMode ? "当前为外网只读连接；管理操作请连接公司 VPN。":"重启、改配置和发送都会先弹确认框；每次操作记入操作记录。").font(sans(12.5)).foregroundStyle(Palette.muted);if !a.canRestart && !model.publicMode {Text("服务重启权限尚未启用").font(sans(12)).foregroundStyle(Palette.muted)}}.padding(20).panel()}
 func spec(_ name:String,_ value:String)->some View{VStack(spacing:0){HStack(alignment:.firstTextBaseline){Text(name).foregroundStyle(Palette.muted);Spacer();Text(value).font(mono(11.5)).multilineTextAlignment(.trailing).textSelection(.enabled)}.frame(minHeight:30);Divider()}}
 var actionPanel:some View {VStack(alignment:.leading,spacing:12){Tag(title:model.publicMode ? "只读查看":"执行操作");Ruler();ScrollView{VStack(alignment:.leading,spacing:14){if let error=model.detailError{Text(error).foregroundStyle(Palette.muted)};if model.publicMode {Text("状态、任务和运行事件可直接查看").font(sans(18,.semibold));Text("生成、发送、重启和修改配置需要 VPN 管理连接。").foregroundStyle(Palette.muted);Button("管理连接设置"){model.opensManagementSettings=true;model.settings=true}.buttonStyle(InstrumentButton())};if !model.actions.isEmpty {Picker("动作",selection:$chosen){ForEach(model.actions){a in Text(a.label).tag(a.name)}}.labelsHidden()};if let action{
  if action.acceptsFile==true {Button{importer=true}label:{VStack(spacing:12){Image(systemName:"doc").font(.system(size:40,weight:.light));Text(file?.lastPathComponent ?? "把合同拖到这里").font(sans(18,.semibold));Text(".docx 或 .pdf · 最大 20 MB").foregroundStyle(Palette.muted)}.frame(maxWidth:.infinity).frame(height:190).background(Palette.well,in:RoundedRectangle(cornerRadius:16)).overlay(RoundedRectangle(cornerRadius:16).stroke(Palette.gray,style:StrokeStyle(lineWidth:1,dash:[4,3])))}.buttonStyle(.plain).onDrop(of:[UTType.fileURL],isTargeted:nil){providers in guard let p=providers.first else{return false};p.loadItem(forTypeIdentifier:UTType.fileURL.identifier,options:nil){item,_ in if let data=item as? Data,let u=URL(dataRepresentation:data,relativeTo:nil),["pdf","docx"].contains(u.pathExtension.lowercased()){DispatchQueue.main.async{file=u}}};return true}}
  ForEach(action.schema["properties"].object.keys.filter{!["preview","confirm"].contains($0)}.sorted(),id:\.self){key in DynamicField(name:key,schema:action.schema["properties"][key],value:Binding(get:{values[key] ?? .string("")},set:{values[key]=$0}))}
  if action.preview {Toggle("只在操作台看结果，不发飞书",isOn:$preview).tint(Palette.green)}
  if let description=action.description,!description.isEmpty{Text(description).font(sans(12.5)).foregroundStyle(Palette.muted)}
  Button(action.label){if preview{submit()}else{confirming=true}}.buttonStyle(InstrumentButton(primary:true)).disabled(!model.canManage || model.busy || action.available==false || !values.allSatisfy{key,value in value.isValidField(action.schema["properties"][key])} || (action.acceptsFile==true && file==nil))
  if let reason=action.unavailableReason {Text(reason).foregroundStyle(Palette.muted)}
 }
 if !model.resources["projects"].array.isEmpty {Divider();Tag(title:"在管项目");ForEach(Array(model.resources["projects"].array.enumerated()),id:\.offset){_,p in HStack{Text(p["name"].text);Spacer();Text(p["remindersPaused"].flag ? "提醒暂停":"提醒开启").foregroundStyle(Palette.muted)}}}
 if !model.resources["queue"].array.isEmpty {Divider();Tag(title:"发送队列");ForEach(Array(model.resources["queue"].array.suffix(8).enumerated()),id:\.offset){_,p in VStack(alignment:.leading){Text(p["date"].text+" · "+ConsoleLabels.jobState(p["state"].text));Text(p["id"].text).font(mono(10)).textSelection(.enabled)}}}
 Divider().padding(.vertical,6);Tag(title:"当前任务");if let j=model.currentJob{Text(j.title).font(sans(15,.bold));ProgressView(value:Double(j.steps?.filter{$0.state=="ok"}.count ?? 0),total:Double(max(1,j.steps?.count ?? 1))).tint(j.state=="run" ? Palette.orange:Palette.green);ForEach(Array((j.steps ?? []).enumerated()),id:\.offset){n,s in HStack(alignment:.top,spacing:12){Text(String(format:"%02d",n+1)).font(mono()).foregroundStyle(Palette.muted);StateDot(state:s.state);VStack(alignment:.leading,spacing:5){Text(s.name).font(sans(14,.semibold));Text(s.detail).font(sans(12.5)).foregroundStyle(Palette.muted)}}};if let e=j.error{Text(e).foregroundStyle(Palette.muted)}}else{Text("暂无操作台任务").foregroundStyle(Palette.muted)}
 if !model.result.isEmpty {Divider();Text("处理结果").font(sans(15,.bold));Text(model.result).font(sans(13.5)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}
 if !model.resources["pendingCoordinators"].array.isEmpty {Divider();Tag(title:"统筹待确认");ForEach(Array(model.resources["pendingCoordinators"].array.enumerated()),id:\.offset){_,v in Text(v["title"].text)}}
 }}.scrollIndicators(.hidden);Text("正文仅在内存展示，不保存到 Mac").font(sans(11.5)).foregroundStyle(Palette.muted)}.padding(20).panel()}
 var activityPanel:some View{VStack(alignment:.leading,spacing:12){Tag(title:"最近运行");Ruler();ScrollView{LazyVStack(spacing:0){ForEach(model.runs){j in Button{Task{await model.showResult(j)}}label:{RunRow(job:j)}.buttonStyle(.plain);Divider()};if model.runs.isEmpty{Text("暂无可用记录").foregroundStyle(Palette.muted).padding(.vertical,30)}}}.frame(height:235);HStack{Tag(title:"日志");Spacer();Picker("级别",selection:$model.logLevel){Text("全部").tag("all");Text("警告").tag("warn");Text("错误").tag("error")}.pickerStyle(.segmented).frame(width:190)};Ruler();ScrollView{Text(model.log.isEmpty ? "等待日志…":model.log).font(mono(12)).foregroundStyle(Palette.panel).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.topLeading).padding(16)}.background(Palette.ink,in:RoundedRectangle(cornerRadius:16));Text(model.publicMode ? "外网仅显示事件类型；详细日志请通过 VPN 查看":"已脱敏：密钥、令牌不会出现在这里").font(sans(12)).foregroundStyle(Palette.muted)}.padding(20).panel().onChange(of:model.logLevel){_,_ in Task{await model.logs()}}}
}
struct DynamicField:View {let name:String;let schema:Value;@Binding var value:Value
 var body:some View{VStack(alignment:.leading,spacing:6){Text(schema["label"].text.isEmpty ? name:schema["label"].text).foregroundStyle(Palette.muted);if case .array = schema["enum"] {Picker(name,selection:Binding(get:{value.text},set:{value = .string($0)})){Text("请选择").tag("");ForEach(schema["enum"].array.map(\.text),id:\.self){v in Text(schema["enumLabels"][v].text.isEmpty ? ConsoleLabels.fieldValue(v,key:name):schema["enumLabels"][v].text).tag(v)}}.labelsHidden()}else if schema["type"].text=="boolean"{Toggle("启用",isOn:Binding(get:{value.flag},set:{value = .bool($0)})).tint(Palette.green)}else if ["expectedText","responseJson"].contains(name){TextEditor(text:Binding(get:{value.text},set:{value = .string($0)})).font(mono(12)).frame(height:100).border(Palette.rule)}else{TextField("",text:Binding(get:{value.text},set:{value=Value.fieldInput($0,schema:schema)})).textFieldStyle(.roundedBorder)}}}
}

struct ConfigEditor: View {
    @EnvironmentObject private var model: ConsoleModel
    @Environment(\.dismiss) private var dismiss
    let agent: String
    let connection: Int
    @ViewState private var snapshot: Value
    @ViewState private var values: [String: Value] = [:]
    @ViewState private var confirm = false
    @ViewState private var saving = false
    @ViewState private var failure: String?
    @ViewState private var needsReload = false

    init(agent: String, connection: Int, snapshot: Value) {
        self.agent = agent
        self.connection = connection
        _snapshot = ViewState(initialValue: snapshot)
    }

    private var fields: [Value] { snapshot["fields"].array }
    private var canSave: Bool {
        !saving && !needsReload && model.canManage && !values.isEmpty && fields.allSatisfy { field in
            values[field["key"].text]?.isValidField(field) ?? true
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("运行配置").font(sans(24, .bold))
            Text(snapshot["restartRequired"].flag ? "已保存的新配置等待服务重启生效。" : "保存的参数将在下次服务重启后生效。")
                .foregroundStyle(Palette.muted)
            ScrollView {
                VStack(spacing: 12) {
                    ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
                        let key = field["key"].text
                        DynamicField(name: key, schema: field, value: Binding(
                            get: { values[key] ?? field["value"] },
                            set: { values[key] = $0 == field["value"] ? nil : $0 }
                        ))
                    }
                    ForEach(snapshot["secrets"].object.keys.sorted(), id: \.self) { key in
                        HStack { Text(key == "apiKey" ? "接口密钥" : key); Spacer(); Text(snapshot["secrets"][key].text).foregroundStyle(Palette.muted) }
                    }
                }.disabled(saving)
            }
            if let failure { Text(failure).foregroundStyle(Palette.ink).textSelection(.enabled) }
            if needsReload {
                Button("读取最新配置，保留我的修改") {
                    saving = true
                    Task {
                        defer { saving = false }
                        do {
                            snapshot = try await model.latestConfig(agent: agent, connection: connection)
                            let latestFields = snapshot["fields"].array
                            values = values.filter { key, value in latestFields.contains { $0["key"].text == key && $0["value"] != value } }
                            needsReload = false
                            failure = "已读取最新配置，请核对修改后再保存。"
                        } catch { failure = error.localizedDescription }
                    }
                }.disabled(saving || !model.canManage)
            }
            HStack {
                Button("取消") { dismiss() }.buttonStyle(InstrumentButton()).disabled(saving)
                Spacer()
                Button(saving ? "正在保存…" : "保存配置") { confirm = true }
                    .buttonStyle(InstrumentButton(primary: true)).disabled(!canSave)
            }
        }
        .padding(28).frame(width: 600, height: 600).background(Palette.body)
        .confirmationDialog("确认修改配置", isPresented: $confirm, titleVisibility: .visible) {
            Button("保存") {
                guard canSave else { return }
                saving = true
                Task {
                    defer { saving = false }
                    do {
                        try await model.updateConfig(values, agent: agent, revision: snapshot["revision"], connection: connection)
                        dismiss()
                    } catch ConsoleError.http(409, _) {
                        needsReload = true
                        failure = "配置已被更新，你填写的内容已保留。"
                    } catch {
                        failure = "保存失败，输入已保留。\(error.localizedDescription)"
                    }
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text(fields.compactMap { field in
                guard let value = values[field["key"].text] else { return nil }
                return "\(field["label"].text)：\(field["value"].text) → \(value.text)"
            }.joined(separator: "\n"))
        }
    }
}
