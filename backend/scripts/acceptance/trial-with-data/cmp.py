import json,sys
x,y=[json.load(open(f)) for f in sys.argv[1:3]]; from collections import defaultdict; A=defaultdict(list)
def w(p,a,b,t):
    if type(a)==type(b)==dict:
        for k in sorted(set(a)|set(b)):
            if k not in a: A['+ '+p+'.'+k].append((t,str(b[k])[:70]))
            elif k not in b: A['- '+p+'.'+k].append((t,str(a[k])[:70]))
            else: w(p+'.'+k,a[k],b[k],t)
    elif type(a)==type(b)==list and len(a)==len(b):
        for i,j in zip(a,b): w(p+'[]',i,j,t)
    elif a!=b: A['~ '+p].append((t,str(a)[:110]+'  =>  '+str(b)[:110]))
import re
for k in sorted(set(x)|set(y)):
    kk=re.sub(r'^(order|return|promo|feed|customer|org|alfa|gamma|delta)( order)? ?([^/]*)',r'\1\2',k) 
    if k not in x or k not in y: A['KEY '+('only before' if k in x else 'only after')].append((k,'')); continue
    w(kk,x[k],y[k],k)
for k,v in A.items(): print(len(v),k,'|',v[0][0],'|',v[0][1])
