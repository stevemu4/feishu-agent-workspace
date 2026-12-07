// SDK start() returns before the socket connects. Its reconnect handshake can
// remain pending forever, so supervision must run outside that promise.
export const WS_PING_TIMEOUT_SECONDS = 45;
export const WS_RECOVERY_TIMEOUT_MS = 180000;
export function startWsWatchdog({client,markHealth,logEvent,exit=code=>process.exit(code),now=Date.now,intervalMs=15000,timeoutMs=WS_RECOVERY_TIMEOUT_MS}) {
  let disconnectedAt=now(),lastState=null,restarting=false;
  const check=()=>{
    if(restarting)return;
    let status;
    try { status=client.getConnectionStatus(); }
    catch { status={state:'unknown'}; }
    const time=now(),connected=status.state==='connected';
    if(connected){
      if(lastState!=='connected')markHealth('ws',time);
      disconnectedAt=null;
    }else{
      markHealth('wsDisconnected',time);
      if(disconnectedAt===null)disconnectedAt=time;
    }
    if(status.state!==lastState){
      logEvent('feishu_ws_state',{state:status.state,reconnectAttempts:status.reconnectAttempts||0});
      lastState=status.state;
    }
    if(!connected&&time-disconnectedAt>=timeoutMs){
      restarting=true;
      logEvent('feishu_ws_watchdog_restart',{state:status.state,disconnectedMs:time-disconnectedAt,reconnectAttempts:status.reconnectAttempts||0});
      // Exit the entire stalled SDK session; launchd KeepAlive starts a clean
      // process. Retrying start() in place can leave stale handshake sockets.
      exit(75);
    }
  };
  const timer=setInterval(check,intervalMs);
  timer.unref?.();
  check();
  return {check,stop:()=>clearInterval(timer)};
}
