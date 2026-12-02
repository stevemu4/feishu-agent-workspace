export type Capacity={totalBytes:number;usedBytes:number;availableBytes:number};
export type Resources={sampledAt:number;cpu:{cores:number;usedPercent:number;sampleSeconds:number}|null;memory:Capacity|null;disk:Capacity|null};
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>k in v);
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function capacity(v:unknown):boolean{return v===null||object(v)&&exact(v,['totalBytes','usedBytes','availableBytes'])&&integer(v.totalBytes)&&v.totalBytes>0&&integer(v.usedBytes)&&integer(v.availableBytes)&&v.usedBytes+v.availableBytes<=v.totalBytes;}
export function validResources(v:unknown,observedAt:number):v is Resources{
 if(!object(v)||!exact(v,['sampledAt','cpu','memory','disk'])||!integer(v.sampledAt)||v.sampledAt<=0||v.sampledAt>observedAt||observedAt-v.sampledAt>10000)return false;
 const c=v.cpu;
 if(c!==null&&(!object(c)||!exact(c,['cores','usedPercent','sampleSeconds'])||!integer(c.cores)||c.cores<1||c.cores>4096||typeof c.usedPercent!=='number'||!Number.isFinite(c.usedPercent)||c.usedPercent<0||c.usedPercent>100||typeof c.sampleSeconds!=='number'||!Number.isFinite(c.sampleSeconds)||c.sampleSeconds<0.1||c.sampleSeconds>60))return false;
 return capacity(v.memory)&&capacity(v.disk);
}
