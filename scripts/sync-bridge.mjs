import fs from 'node:fs';
import path from 'node:path';
for(const id of ['consumer','project','contract','meeting']){
 const dest=path.resolve('agents',id,'src/console');fs.mkdirSync(dest,{recursive:true});
 for(const name of fs.readdirSync('shared').filter(n=>n.endsWith('.mjs')))fs.copyFileSync(path.resolve('shared',name),path.join(dest,name));
}
