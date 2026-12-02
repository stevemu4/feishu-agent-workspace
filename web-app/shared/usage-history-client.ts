export type {UsageHistoryResult} from './usage-history';
export const beijingDay=(now=Date.now())=>new Date(now+8*3600000).toISOString().slice(0,10);
export const shiftDay=(date:string,n:number)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
