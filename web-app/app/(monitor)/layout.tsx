import {MonitorProvider} from '../monitor-provider';
import Topbar from '../topbar';
export default function MonitorLayout({children}:{children:React.ReactNode}) {
  return <MonitorProvider><div className="agentOps"><Topbar/>{children}</div></MonitorProvider>;
}
