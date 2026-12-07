import SwiftUI

struct WorkshopDeskView: View {
    @ObservedObject var page: WorkshopPage
    @ObservedObject var desk: WorkshopDesktop
    let onReturn: () -> Void
    @ViewState private var search = ""

    private var showsEditor: Bool {
        desk.pane != .projects || desk.phase == .support
    }
    private var matches: [WorkshopProjectRow] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty ? desk.projects : desk.projects.filter { $0.name.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        HStack(spacing: 0) {
            if !showsEditor { sidebar; Divider() }
            VStack(spacing: 0) {
                if showsEditor { editorBar; Divider() }
                ZStack {
                    WorkshopWebView(page:page)
                        .opacity(showsEditor && page.loadError == nil ? 1 : 0)
                        .allowsHitTesting(showsEditor && page.loadError == nil)
                        .accessibilityHidden(!showsEditor || page.loadError != nil)
                    if !showsEditor { library }
                    if let issue = page.loadError {
                        ContentUnavailableView {
                            Label("工作坊暂时无法连接",systemImage:"wifi.exclamationmark")
                        } description: { Text(issue) } actions: {
                            Button("重试") { page.reload() }.buttonStyle(InstrumentButton(primary:true))
                        }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Palette.panel)
                    }
                }
                if let message = desk.error, !desk.newProjectForm {
                    HStack {
                        Image(systemName:"exclamationmark.circle"); Text(message).textSelection(.enabled)
                        if desk.pane == .projects && desk.phase == .ready { Button("返回编辑器") { desk.returnToEditor() } }
                        Spacer(); Button("关闭") { desk.error = nil }
                    }.font(sans(12)).padding(12).background(Palette.well)
                }
            }
        }
        .foregroundStyle(Palette.ink).background(Palette.panel)
        .onChange(of:desk.tool) { _,_ in search = "" }
        .onChange(of:desk.phase) { _,phase in if phase != .ready { search = "" } }
        .sheet(isPresented:$desk.newProjectForm) { WorkshopCreateSheet(desk:desk) }
    }

    private var sidebar: some View {
        VStack(alignment:.leading,spacing:0) {
            Button(action:onReturn) {
                HStack(spacing:8) {
                    BrandMark().frame(width:26,height:26)
                    VStack(alignment:.leading,spacing:2) {
                        Text("Agent 操作台").font(sans(15,.bold))
                        Text(AppIdentity.version).font(mono(11)).foregroundStyle(Palette.muted)
                    }
                    Spacer(minLength:3); Image(systemName:"chevron.left").font(.system(size:11,weight:.semibold)).foregroundStyle(Palette.muted)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityLabel("返回操作台")
            Divider().padding(.vertical,21)
            Text("营销工作坊").font(sans(12,.semibold)).foregroundStyle(Palette.muted).padding(.leading,10).padding(.bottom,10)
            ForEach(WorkshopTool.allCases) { item in
                Button { desk.showProjects(item) } label: {
                    HStack(spacing:11) {
                        Image(systemName:item.icon).font(.system(size:15,weight:.medium)).frame(width:21)
                        Text(item.title).font(sans(14,desk.tool == item ? .bold : .medium)); Spacer()
                    }.padding(.horizontal,11).frame(height:40)
                    .foregroundStyle(desk.tool == item ? Palette.green : Palette.ink)
                    .background(desk.tool == item ? Palette.green.opacity(0.10) : Color.clear,in:RoundedRectangle(cornerRadius:8))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(desk.busy).accessibilityAddTraits(desk.tool == item ? [.isSelected] : [])
            }
            Spacer(minLength:20)
            Divider().padding(.vertical,12)
            HStack {
                Image(systemName:"person.crop.circle").font(.system(size:20)).foregroundStyle(Palette.muted)
                Text(desk.account.isEmpty ? "工作坊账号" : desk.account).font(sans(12,.semibold)).lineLimit(1)
                Spacer()
                moreMenu
            }.padding(.horizontal,5)
        }.padding(.horizontal,15).padding(.vertical,20).frame(width:206)
        .frame(maxHeight:.infinity).background(Palette.body)
    }

    private var library: some View {
        VStack(alignment:.leading,spacing:0) {
            HStack(alignment:.center,spacing:15) {
                VStack(alignment:.leading,spacing:5) {
                    Text(desk.tool.title).font(sans(28,.bold))
                    if desk.phase == .ready {
                        Text(desk.busy && desk.projects.isEmpty ? "正在读取项目…" : "本机项目 · \(desk.projects.count)")
                            .font(sans(12)).foregroundStyle(Palette.muted)
                    }
                }
                Spacer()
                if desk.phase == .ready {
                    Button { desk.requestCreate() } label: { Label("新建" + desk.tool.noun,systemImage:"plus") }
                    .buttonStyle(InstrumentButton(primary:true)).disabled(desk.busy)
                }
            }.padding(.bottom,19)
            Divider()
            switch desk.phase {
            case .signedOut:
                VStack(spacing:16) {
                    Text("本机营销工作坊").font(sans(23,.bold))
                    Text("用演示项目试用测算、宣讲和文案。").font(sans(14))
                    Button("进入演示工作坊") { desk.signIn(name:"demo",password:"workshop-demo") }
                        .buttonStyle(InstrumentButton(primary:true)).disabled(desk.busy)
                }.frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.center)
            case .loading:
                ProgressView("正在打开工作坊…").frame(maxWidth:.infinity,maxHeight:.infinity)
            case .ready:
                projectList
            case .support: EmptyView()
            }
        }.padding(.horizontal,32).padding(.top,25).padding(.bottom,20)
        .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Palette.panel)
    }

    private var projectList: some View {
        VStack(alignment:.leading,spacing:0) {
            HStack(spacing:9) {
                Image(systemName:"magnifyingglass").foregroundStyle(Palette.muted)
                TextField("搜索项目名称",text:$search).textFieldStyle(.plain).font(sans(13))
                if !search.isEmpty { Button { search = "" } label:{Image(systemName:"xmark.circle.fill")}.buttonStyle(.plain).accessibilityLabel("清除搜索") }
            }.padding(.horizontal,12).frame(height:36).background(Palette.body,in:RoundedRectangle(cornerRadius:8))
                .padding(.vertical,18)
            if matches.isEmpty {
                VStack(spacing:12) {
                    Image(systemName:search.isEmpty ? "folder" : "magnifyingglass").font(.system(size:29,weight:.light)).foregroundStyle(Palette.muted)
                    Text(desk.busy ? "正在读取…" : search.isEmpty ? "还没有" + desk.tool.noun : "没有匹配的项目")
                        .font(sans(16,.semibold))
                    if search.isEmpty && !desk.busy {
                        Button("从备份恢复…") { desk.restore() }.buttonStyle(.link)
                    }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing:0) {
                        ForEach(matches) { project in
                            HStack(spacing:14) {
                                Button { desk.open(project) } label: {
                                    HStack(spacing:13) {
                                        Image(systemName:desk.tool.icon).font(.system(size:18,weight:.medium)).foregroundStyle(Palette.green)
                                            .frame(width:38,height:40).background(Palette.green.opacity(0.07),in:RoundedRectangle(cornerRadius:8))
                                        VStack(alignment:.leading,spacing:4) {
                                            Text(project.name).font(sans(15,.semibold)).lineLimit(1)
                                            if !project.detail.isEmpty { Text(project.detail).font(sans(12)).foregroundStyle(Palette.muted).lineLimit(1) }
                                        }
                                        Spacer(minLength:4)
                                        if desk.tool != .calculator { Image(systemName:"chevron.right").foregroundStyle(Palette.muted) }
                                    }.contentShape(Rectangle())
                                }.buttonStyle(.plain).accessibilityLabel("打开" + project.name)
                                if desk.tool == .calculator {
                                    nextActions(project)
                                }
                            }.padding(.vertical,12).disabled(desk.busy)
                            Divider()
                        }
                    }
                }
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }

    private var editorBar: some View {
        HStack(spacing:13) {
            Button(action:onReturn) { HStack(spacing:6) { BrandMark().frame(width:23,height:23); Text(AppIdentity.version).font(mono(11)) } }
                .buttonStyle(.plain).help("返回操作台").accessibilityLabel("返回操作台")
            Divider().frame(height:16)
            Button { desk.returnToProjects() } label: { Label("项目列表",systemImage:"sidebar.left") }
                .buttonStyle(.plain).font(sans(13,.semibold)).disabled(desk.busy)
            Image(systemName:"chevron.right").font(.system(size:9)).foregroundStyle(Palette.muted)
            Text(desk.pane == .account ? "工作坊账号" : desk.phase == .support && !page.host.isEmpty ? page.host : desk.tool.title)
                .font(sans(14,.bold)).lineLimit(1)
            if desk.pane == .editor && !desk.editorTitle.isEmpty {
                Text(desk.editorTitle).font(sans(13)).lineLimit(1).truncationMode(.tail)
            }
            Spacer()
            if desk.pane == .editor && desk.phase == .ready && !desk.linkedID.isEmpty {
                HStack(spacing:4) {
                    ForEach(WorkshopTool.allCases) { item in
                        Button { desk.switchLinkedTool(to:item) } label: {
                            Label(item.title,systemImage:item.icon)
                                .padding(.horizontal,9).frame(height:28)
                                .foregroundStyle(desk.tool == item ? Palette.green : Palette.muted)
                                .background(desk.tool == item ? Palette.green.opacity(0.1) : .clear,in:RoundedRectangle(cornerRadius:6))
                        }.buttonStyle(.plain).disabled(desk.tool == item)
                    }
                }
            }
            if page.isLoading || desk.busy { ProgressView().controlSize(.small) }
            moreMenu
        }.buttonStyle(.bordered).controlSize(.small).disabled(desk.busy)
            .padding(.horizontal,18).frame(height:44).background(Palette.body)
    }

    private func nextActions(_ project: WorkshopProjectRow? = nil) -> some View {
        HStack(spacing:12) {
            Button { desk.continueCalculator(in:.briefing, project:project) } label: {
                Label("做宣讲",systemImage:WorkshopTool.briefing.icon).padding(.vertical,6)
            }.help("打开这个项目的宣讲稿")
            Divider().frame(height:13)
            Button { desk.continueCalculator(in:.copydesk, project:project) } label: {
                Label("写文案",systemImage:WorkshopTool.copydesk.icon).padding(.vertical,6)
            }.help("打开这个项目的文案")
        }.buttonStyle(.plain).font(sans(12,.semibold)).foregroundStyle(Palette.green).fixedSize()
    }

    private var moreMenu: some View {
        Menu {
            if desk.phase == .ready {
                Button("从备份恢复…") { desk.restore() }
                if desk.tool == .briefing { Button("导入测算项目…") { desk.restore(calculator:true) } }
                Button("切换编辑器深浅色") { desk.accountAction("theme") }
                Divider()
                if desk.isAdmin { Button("管理台") { desk.accountAction("admin") } }
                Button("修改密码") { desk.accountPage("password") }
                Button("退出工作坊账号") { desk.accountAction("logout") }
                Divider()
            }
            Button("打开完整工作坊") { desk.completeView() }
            Button("重新连接") { page.reload() }
        } label: { Image(systemName:"ellipsis.circle").font(.system(size:17)).frame(width:24,height:26) }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(desk.busy).help("更多操作").accessibilityLabel("更多操作")
    }
}

private struct WorkshopSignIn: View {
    @ObservedObject var desk: WorkshopDesktop
    @ViewState private var name = ""
    @ViewState private var password = ""
    private var canSubmit: Bool { !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && !password.isEmpty && !desk.busy }
    private func submit() {
        guard canSubmit else { return }
        desk.signIn(name:name.trimmingCharacters(in:.whitespacesAndNewlines),password:password)
        password = ""
    }
    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Image(systemName:"person.crop.circle").font(.system(size:30,weight:.light)).foregroundStyle(Palette.green)
            Text("登录工作坊").font(sans(21,.bold))
            Text("用原有工作坊账号打开这台 Mac 上的项目。").font(sans(13)).foregroundStyle(Palette.muted)
            VStack(alignment:.leading,spacing:6) {
                Text("账号").font(sans(12,.semibold))
                TextField("工作坊账号",text:$name).textContentType(.username).textFieldStyle(.roundedBorder).controlSize(.large)
            }
            VStack(alignment:.leading,spacing:6) {
                Text("密码").font(sans(12,.semibold))
                SecureField("密码",text:$password).textContentType(.password).textFieldStyle(.roundedBorder).controlSize(.large).onSubmit(submit)
            }
            HStack {
                Button(desk.busy ? "正在登录…" : "登录",action:submit).buttonStyle(InstrumentButton(primary:true)).disabled(!canSubmit)
                Spacer()
                Button("注册账号") { desk.accountPage("register") }
                Button("找回账号") { desk.accountPage("recover") }
            }.buttonStyle(.link).font(sans(12)).padding(.top,3)
        }.frame(width:330).padding(.bottom,18)
    }
}

private struct WorkshopCreateSheet: View {
    @ObservedObject var desk: WorkshopDesktop
    @ViewState private var name = ""
    @ViewState private var level = ""
    @ViewState private var tag = "纯产品"
    @ViewState private var hasLaunchDate = false
    @ViewState private var launchDate = Date()
    private var launch: String {
        guard hasLaunchDate else { return "" }
        let parts = Calendar(identifier:.gregorian).dateComponents([.year,.month,.day],from:launchDate)
        return String(format:"%04d-%02d-%02d",parts.year!,parts.month!,parts.day!)
    }
    var body: some View {
        VStack(alignment:.leading,spacing:17) {
            Label("新建" + desk.tool.noun, systemImage:desk.tool.icon).font(sans(22,.bold))
            VStack(alignment:.leading,spacing:6) {
                Text("项目名称").font(sans(13,.semibold))
                TextField("项目名称",text:$name).textFieldStyle(.roundedBorder).controlSize(.large)
            }
            if desk.tool == .calculator {
                Picker("项目级别",selection:$level) {
                    Text("请选择").tag(""); ForEach(["S","A","B"],id:\.self) { Text($0 + " 级").tag($0) }
                }
                Picker("项目类型",selection:$tag) {
                    ForEach(["纯产品","IP联名","跨界联名","代言人"],id:\.self) { Text($0).tag($0) }
                }
                HStack {
                    Toggle("设置上线日期",isOn:$hasLaunchDate).toggleStyle(.checkbox)
                    Spacer()
                    if hasLaunchDate {
                        DatePicker("上线日期",selection:$launchDate,displayedComponents:.date).labelsHidden().environment(\.locale,Locale(identifier:"zh_CN"))
                    }
                }
            }
            if let message = desk.error { Text(message).font(sans(12)).foregroundStyle(.red) }
            Divider()
            HStack {
                Spacer()
                Button("取消") { desk.newProjectForm = false; desk.error = nil }.keyboardShortcut(.cancelAction)
                Button("创建并打开") { desk.create(name:name,level:level,tag:tag,launch:launch) }
                    .keyboardShortcut(.defaultAction).disabled(name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ||
                        name.count > (desk.tool == .briefing ? 80 : 200) || (desk.tool == .calculator && level.isEmpty))
            }
        }.disabled(desk.busy).padding(26).frame(width:410).font(sans(13)).interactiveDismissDisabled(desk.busy)
    }
}
