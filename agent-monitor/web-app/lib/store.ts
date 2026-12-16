import {inSequence} from './sequence.ts';
import {getStore} from '@edgeone/pages-blob';
import {storageRoot,fileStore} from './file-store.ts';
const cloud=()=>getStore('agent-monitor-data');
const disk=()=>{const root=storageRoot();return root?fileStore(root):null};
export async function read<T>(key:string):Promise<T|null>{const d=disk();return d?d.read<T>(key):await cloud().get(key,{type:'json',consistency:'strong'}) as T|null}
export async function write(key:string,value:unknown){const d=disk();if(d)await d.write(key,value);else await cloud().setJSON(key,value)}
export async function remove(key:string){const d=disk();if(d)await d.remove(key);else await cloud().delete(key)}
export async function listKeys(prefix:string):Promise<string[]>{const d=disk();if(d)return d.listKeys(prefix);const result=await cloud().list({prefix,paginate:true,consistency:'strong'});return result.blobs.map(b=>b.key)}

export function update<T>(key:string,merge:(previous:T|null)=>T):Promise<T>{
 return inSequence(key,async()=>{
  const previous=await read<T>(key);
  const next=merge(previous);
  if(next!==previous)await write(key,next);
  return next;
 });
}
