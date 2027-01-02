import json,urllib.request,http.cookiejar
B='http://127.0.0.1:3900/api/v1'
class C:
    def __init__(s): s.o=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def __call__(s,m,p,b=None,ok=True):
        r=urllib.request.Request(B+p,method=m,data=None if b is None else json.dumps(b).encode(),headers={} if b is None else {'content-type':'application/json'})
        import time
        for n in range(9):
            try: t=s.o.open(r,timeout=60); st,raw=t.status,t.read()
            except urllib.error.HTTPError as e: st,raw=e.code,e.read()
            if st!=429: break
            time.sleep(10)
        try: d=json.loads(raw) if raw else None
        except Exception: d=raw[:300]
        if ok and st>=400: print('  !!',m,p,st,str(d)[:700])
        s.st=st
        return d.get('data',d) if isinstance(d,dict) and st<400 else d
def admin():
    a=C(); a('POST','/auth/admin/login',{'email':'admin@example.com','password':'Trial-pass-2027'}); return a
def buyer(mail,pw='Buyer-pass-2027'):
    b=C(); b('POST','/auth/customer/login',{'email':mail,'password':pw}); return b
