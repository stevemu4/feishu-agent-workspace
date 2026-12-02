import {AnimatedNumber,Disclosure} from './components/motion-ui';
import type {Resources,Capacity} from '../shared/resources';

const GIB=1024**3;
function size(bytes:number){
  return bytes>=GIB?(bytes/GIB).toFixed(2)+' GiB':(bytes/1024**2).toFixed(0)+' MiB';
}
function capacityMetric(name:string,capacity?:Capacity|null){
  if(!capacity) return {name,value:null,detail:[]};
  const {usedBytes,totalBytes,availableBytes}=capacity;
  const used=usedBytes>=GIB && totalBytes>=GIB?(usedBytes/GIB).toFixed(2):size(usedBytes);
  return {
    name,value:Math.round(usedBytes/totalBytes*1000)/10,
    detail:[used+' / '+size(totalBytes),'可用 '+size(availableBytes)],
  };
}
type Props={resources?:Resources|null;stale:boolean;pageStale:boolean;error:boolean;loading:boolean};
export default function ResourcePanel({resources,stale,pageStale,error,loading}:Props){
  const cpu=resources?.cpu;
  const metrics=[
    {name:'CPU',value:cpu?.usedPercent??null,detail:cpu?[cpu.cores+' 核',cpu.sampleSeconds+' 秒采样']:[]},
    capacityMetric('内存',resources?.memory),
    capacityMetric('系统磁盘',resources?.disk),
  ];
  const note=loading?'正在读取':stale?'心跳已过期':pageStale?'页面未同步，显示上次采样':error?'刷新失败，以下为上次记录':resources?'最近采样':'等待服务器上报资源指标';
  return <section className="resources" data-loading={loading} aria-labelledby="resource-title">
    <div className="sectionHead"><h2 id="resource-title">服务器资源</h2>
      {!stale&&!pageStale&&!error&&metrics.filter(m=>(m.value??0)>=85).map(m=><span className="warnText" key={m.name}>{m.name==='系统磁盘'?'磁盘空间偏紧':m.name==='内存'?'内存偏紧':'CPU 负载高'}</span>)}
      <p>{note}{resources&&' · '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(resources.sampledAt)}</p>
    </div>
    <div className={'resourceGrid'+(stale||pageStale||error?' resourceOld':'')}>
      {metrics.map(({name,value,detail})=><article className="resourceMetric" key={name} data-load={(value??0)>=85?'high':(value??0)>=70?'elevated':'normal'}>
        <h3>{name}</h3><strong>{value===null?'暂无数据':<AnimatedNumber value={value}/>}</strong>
        <div className="meterTrack" role={value===null?undefined:'meter'} aria-label={name+'使用率'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value??undefined}>
          <i style={{transform:'scaleX('+((value??0)/100)+')'}}/>
        </div>
        <p>{detail.length?detail.map(line=><span key={line}>{line}</span>):'尚未获得有效采样'}</p>
      </article>)}
    </div>
    <Disclosure title="采样口径" storeKey="resources"><p className="resourceNote">
      {resources&&<>采样时间 {new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(resources.sampledAt)} · </>}
      CPU 是短时采样；内存按可用内存计算，包含可回收缓存。磁盘可用空间已扣除系统保留空间。
    </p></Disclosure>
  </section>;
}
