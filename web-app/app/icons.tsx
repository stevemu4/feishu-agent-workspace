import type {SVGProps} from 'react';
type Props=SVGProps<SVGSVGElement>&{size?:number};
const icon=(path:string)=>function Icon({size=18,...props}:Props){return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={path}/></svg>};
export const Activity=icon('M3 12h4l3-8 4 16 3-8h4');
export const ChevronDown=icon('m6 9 6 6 6-6');
export const RefreshCw=icon('M20 7v5h-5 M4 17v-5h5 M5 8a8 8 0 0 1 14-2l1 2 M4 16l1 2a8 8 0 0 0 14-2');
