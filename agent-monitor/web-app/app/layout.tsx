import type {Metadata} from 'next';
import './globals.css';
import './glass.css';
import './inbox.css';
export const metadata:Metadata={title:'Agent / OPS · 交付中心',description:'私有 Agent 状态监控',icons:{icon:[{url:'/favicon.ico?v=linlee-20261125',sizes:'16x16 32x32 48x48 64x64'},{url:'/favicon-32.png?v=linlee-20261125',type:'image/png',sizes:'32x32'}],apple:'/apple-touch-icon.png?v=linlee-20261125'},robots:{index:false,follow:false}};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="zh-CN" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:"try{document.documentElement.dataset.theme=localStorage.getItem('ops.theme')||'system'}catch{}"}}/></head><body>{children}</body></html>}
