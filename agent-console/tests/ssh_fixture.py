import base64, json, os, sys, threading, time
lock=threading.Lock()
def emit(value, fragmented=False):
    data=json.dumps(value).encode()+b'\n'
    with lock:
        if fragmented:
            for i in range(0,len(data),7):
                sys.stdout.buffer.write(data[i:i+7]);sys.stdout.buffer.flush()
        else:
            sys.stdout.buffer.write(data);sys.stdout.buffer.flush()
emit({'version':1,'kind':'ready'}, True)
def respond(p):
    route=p['route']
    if route=='/disconnect':
        os._exit(0)
    if route=='/bad':
        emit({'version':2,'kind':'ready'}); return
    if route=='/slow':time.sleep(.3)
    if route=='/hang':time.sleep(2)
    body=base64.b64decode(p.get('body','')) or route.encode()
    emit({'version':1,'id':p['id'],'status':409 if route=='/conflict' else 200,'body':base64.b64encode(body).decode()}, route=='/fragment')
for line in sys.stdin.buffer:
    p=json.loads(line)
    threading.Thread(target=respond,args=(p,),daemon=True).start()
