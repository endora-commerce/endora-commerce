from cl import *
import json
a=admin(); G=json.load(open('g.json'))
print('courier',[ (m['code'],m['adapter'],m['status'],m['availability'].get('available')) for m in a('GET','/admin/delivery-methods')])
print(a('GET','/admin/delivery-methods/adapters'))
ps=a('GET','/admin/catalog/products?pageSize=60',ok=False); print(a.st,str(ps)[:300])
b=buyer('alfa@example.com')
ids=json.loads(json.dumps(ps)) if a.st==200 else None
for p in('/catalog/products?pageSize=5','/catalog/search?pageSize=5','/storefront/products?pageSize=5'): r=b('GET',p,ok=False); print(p,b.st,str(r)[:200])
