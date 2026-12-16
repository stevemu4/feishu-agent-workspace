export default function AccessPanel({label,tone,syncedAt,pageStale,receivedAt,agents}:{label:string;tone:string;syncedAt:string;pageStale:boolean;receivedAt:string;agents:{name:string;readable:boolean|null}[]}){
 return <div className="access">
  <section aria-labelledby="ac-collector">
   <div className="accessHead"><h2 id="ac-collector">采集器</h2><span className={'chip '+tone}>{label}</span></div>
   <p>服务器负责采集，监控站只负责展示。这里不能远程启动、停止或操作 Agent。</p>
   <dl className="kv">
    <div><dt>上报频率</dt><dd>每 60 秒</dd></div>
    <div><dt>过期判定</dt><dd>超过 3 分钟没收到</dd></div>
    <div><dt>页面最近同步</dt><dd>{syncedAt}{pageStale&&' · 页面超过 90 秒未同步'}</dd></div>
    <div><dt>最近一次上报</dt><dd>{receivedAt}</dd></div>
   </dl>
   <h3>运行账本</h3>
   <dl className="kv">{agents.map(a=><div key={a.name}><dt>{a.name}</dt><dd className={a.readable===false?'warnText':''}>{a.readable===null?'等待状态记录':a.readable?'可以读取':'账本读取异常'}</dd></div>)}</dl>
   <p className="muted">账本能读取不代表业务任务成功，运行结果在「全部 Agent」里看。</p>
  </section>
  <section aria-labelledby="ac-who">
   <h2 id="ac-who">谁能看</h2>
   <dl className="rules">
    <div><dt>管理员</dt><dd>登录后查看运行状态、费用和历史记录。没有公开注册，也没有访客入口。</dd></div>
    <div><dt>只读账号</dt><dd>使用独立邮箱和密码查看运行总览、Agent 告警和费用。</dd></div>
    <div><dt>服务器采集器</dt><dd>只能提交签过名的状态数据，不能登录看板，也读不到管理员账户。</dd></div>
    <div><dt>未登录的人</dt><dd>读不到任何监控数据，打开页面会被带到登录页。</dd></div>
   </dl>
  </section>
  <section aria-labelledby="ac-data">
   <h2 id="ac-data">上传了什么</h2>
   <dl className="rules">
    <div><dt>会上传</dt><dd>运行和连接状态、任务数量和时间、最近操作的动作类别与脱敏回执、异常任务的期号、合同标题或任务简称、短编号、时间、原因类别及异常日报项目名、已记录的 API 调用和费用汇总，以及 CPU、内存和系统磁盘用量。</dd></div>
    <div><dt>不会上传</dt><dd>合同正文、群聊内容、原始日志、模型 API Key、签名私钥。</dd></div>
    <div><dt>签名校验</dt><dd>每次上报都校验来源和时间。重复发送旧记录不会延长在线状态。</dd></div>
   </dl>
  </section>
  <section aria-labelledby="ac-new">
   <h2 id="ac-new">接入新的 Agent</h2>
   <ol className="steps">
    <li><b>确定看什么</b>分清进程、连接和业务成功各从哪里读；要统计费用，先得有调用账本。</li>
    <li><b>配置服务器采集</b>给新 Agent 写采集规则，再加到允许上报的名单里。</li>
    <li><b>核对真实心跳</b>确认签名上报、状态显示，以及停止上报后会显示过期。</li>
   </ol>
   <p className="muted">目前由管理员手动接入，页面里还不能新增 Agent、改密码或编辑权限。</p>
  </section>
 </div>;
}
