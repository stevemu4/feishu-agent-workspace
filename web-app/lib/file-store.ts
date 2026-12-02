import {mkdir,readFile,rename,writeFile,unlink,readdir} from 'node:fs/promises';
import {dirname,resolve,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
export function storageRoot(env:NodeJS.ProcessEnv=process.env):string|null{
 const backend=env.MONITOR_STORAGE;
 if(backend&&backend!=='filesystem'&&backend!=='cloud')throw Error('invalid_storage_backend');
 if(backend==='filesystem'){
  if(!env.MONITOR_DATA_DIR||!isAbsolute(env.MONITOR_DATA_DIR))throw Error('absolute_data_directory_required');
  return resolve(env.MONITOR_DATA_DIR);
 }
 if(!backend&&env.NODE_ENV==='development'&&env.MONITOR_LOCAL_DATA==='1')return resolve('.data');
 return null;
}
export function fileStore(root:string){
 const path=(key:string)=>{
  if(!key||key.includes('\\')||key.split('/').some(p=>!p||p==='.'||p==='..')||key.includes('\0'))throw Error('invalid_storage_key');
  return resolve(root,key);
 };
 return {
  async read<T>(key:string):Promise<T|null>{try{return JSON.parse(await readFile(path(key),'utf8')) as T}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e}},
  async write(key:string,value:unknown){
   const p=path(key);await mkdir(dirname(p),{recursive:true,mode:0o700});const tmp=p+'.tmp-'+randomUUID();
   try{await writeFile(tmp,JSON.stringify(value),{mode:0o600});await rename(tmp,p)}finally{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e})}
  },
  async remove(key:string){try{await unlink(path(key))}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}},
  async listKeys(prefix:string){
   const clean=prefix.replace(/\/$/,'');if(clean)path(clean);
   const walk=async(dir:string):Promise<string[]>=>{
    let entries;try{entries=await readdir(dir?path(dir):root,{withFileTypes:true})}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return [];throw e}
    const results=await Promise.all(entries.map(e=>{const key=dir?dir+'/'+e.name:e.name;return e.isDirectory()?walk(key):Promise.resolve(e.isFile()&&!e.name.includes('.tmp-')?[key]:[])}));return results.flat();
   };
   return (await walk('')).filter(k=>k.startsWith(prefix));
  }
 };
}
