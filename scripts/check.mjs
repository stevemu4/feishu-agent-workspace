import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
for(const dir of ['shared','server','scripts'])for(const name of fs.readdirSync(dir))if(name.endsWith('.mjs'))execFileSync(process.execPath,['--check',dir+'/'+name],{stdio:'inherit'});
