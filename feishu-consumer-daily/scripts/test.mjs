// Launch the CLI acceptance test outside the main test pool. The child process
// deadlines stay in force. Discover every test file, including future additions.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
const files=fs.readdirSync('test').filter(file=>file.endsWith('.test.js')).sort().map(file=>'test/'+file);
const cli='test/daily-pipeline.test.js';
if(!files.includes(cli))throw new Error('Missing daily pipeline acceptance test');
for(const suite of [[cli],files.filter(file=>file!==cli)]){
  if(!suite.length)continue;
  const {status,error}=spawnSync(process.execPath,['--test','--test-concurrency=2',...suite],{stdio:'inherit'});
  if(error)throw error;
  if(status!==0)process.exitCode=status||1;
}
