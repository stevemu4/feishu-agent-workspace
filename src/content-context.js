import {AsyncLocalStorage} from 'node:async_hooks';
const context=new AsyncLocalStorage();
export const contentWritesAllowed=()=>context.getStore()?.persist!==false;
export const withoutContentWrites=fn=>context.run({persist:false},fn);
