import fs from 'node:fs';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

export function cpuCounters(text){
 const values=text.split('\n').find(x=>x.startsWith('cpu '))?.trim().split(/\s+/).slice(1,9).map(Number);
 if(!values||values.length!==8||values.some(x=>!Number.isSafeInteger(x)||x<0))throw Error('cpu_unavailable');
 return {total:values.reduce((a,b)=>a+b,0),idle:values[3]+values[4]};
}
export function cpuPercent(before,after){
 const total=after.total-before.total,idle=after.idle-before.idle;
 if(total<=0||idle<0||idle>total)throw Error('cpu_unavailable');
 return Math.round((total-idle)/total*1000)/10;
}
export function memoryUsage(text){
 const values=Object.fromEntries(text.split('\n').map(x=>x.match(/^(MemTotal|MemAvailable):\s+(\d+) kB$/)).filter(Boolean).map(x=>[x[1],Number(x[2])*1024]));
 const totalBytes=values.MemTotal,availableBytes=values.MemAvailable;
 if(!Number.isSafeInteger(totalBytes)||totalBytes<=0||!Number.isSafeInteger(availableBytes)||availableBytes<0||availableBytes>totalBytes)throw Error('memory_unavailable');
 return {totalBytes,usedBytes:totalBytes-availableBytes,availableBytes};
}
export function diskUsage(stat){
 const totalBytes=stat.blocks*stat.bsize,usedBytes=(stat.blocks-stat.bfree)*stat.bsize,availableBytes=stat.bavail*stat.bsize;
 if(![totalBytes,usedBytes,availableBytes].every(x=>Number.isSafeInteger(x)&&x>=0)||totalBytes<=0||usedBytes+availableBytes>totalBytes)throw Error('disk_unavailable');
 return {totalBytes,usedBytes,availableBytes};
}
// No hostname, address, process command, environment or filesystem listing is uploaded.
// Each probe fails independently; missing measurements are never reported as zero.
export async function collectResources(){
 if(process.platform!=='linux')return null;
 let cpu=null,memory=null,disk=null;
 try{const before=cpuCounters(fs.readFileSync('/proc/stat','utf8'));await delay(1000);cpu={cores:os.cpus().length,usedPercent:cpuPercent(before,cpuCounters(fs.readFileSync('/proc/stat','utf8'))),sampleSeconds:1};}catch{cpu=null;}
 try{memory=memoryUsage(fs.readFileSync('/proc/meminfo','utf8'));}catch{memory=null;}
 try{disk=diskUsage(fs.statfsSync('/'));}catch{disk=null;}
 return {sampledAt:Date.now(),cpu,memory,disk};
}
