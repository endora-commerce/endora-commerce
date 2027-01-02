import sys,json,os
from cl import *
out=sys.argv[1]; G=json.load(open('g.json')); a=admin(); D={}
def g(k,c,p): D[k]=c('GET',p,ok=False) if True else None; D[k]={'st':c.st,'d':D[k]}
os_=[o for pg in(1,2) for o in a('GET',f'/admin/orders?pageSize=50&page={pg}')]
D['orders-list']=sorted([[str(o.get('businessId')),o['status'],o['paymentStatus'],o['total'],o['currency']] for o in os_])
for o in os_:
    n='order '+str(o['businessId']); i=o['id']
    for s in('','/payments','/refund-mark','/comments','/shipments'): g(n+s,a,f'/admin/orders/{i}{s}')
for r in a('GET','/admin/returns?pageSize=100')['rows']:
    n='return '+str(r.get('number',r.get('businessId',r['id'])))
    for s in('','/refund-statement','/comments','/shipments'): g(n+s,a,f"/admin/returns/{r['id']}{s}")
for k,i in G['promos'].items():
    for s in('','/coupons','/stats'): g(f'promo {k}{s}',a,f'/admin/promotions/{i}{s}')
for k,i in G['feeds'].items():
    for s in('','/runs','/delivery'): g(f'feed {k}{s}',a,f'/admin/product-feeds/{i}{s}')
for p in('/admin/credit-limits','/admin/promotions','/admin/product-feeds','/admin/orders/statuses','/admin/payment-methods','/admin/delivery-methods','/admin/customers','/admin/organizations','/admin/invoices?pageSize=100','/admin/modules','/admin/crm/workflow','/admin/crm/opportunities','/admin/returns/statuses','/admin/settings','/admin/inventory/low-stock','/admin/warehouses','/admin/price-books','/admin/returns/reasons','/admin/forms'): g(p,a,p)
for c in a('GET','/admin/customers?pageSize=50'): 
    for s in('','/history','/orders'): g('customer '+c['id'][:8]+s,a,f"/admin/customers/{c['id']}{s}")
for o in a('GET','/admin/organizations?pageSize=50'):
    for s in('','/history','/credit-limit','/addresses'): g('org '+o['name']+s,a,f"/admin/organizations/{o['id']}{s}")
for m in('alfa','gamma','delta'):
    b=buyer(m+'@example.com')
    for p in('/me/customer','/me/credit-limit','/orders?pageSize=50','/returns','/cart','/payment-methods','/delivery-methods'): g(f'{m} {p}',b,p)
    for o in (D[f'{m} /orders?pageSize=50']['d'] if D[f'{m} /orders?pageSize=50']['st']==200 else []): g(f"{m} order {o.get('businessId',o['id'])}",b,f"/orders/{o['id']}")
json.dump(D,open(out,'w'),ensure_ascii=False,indent=1,sort_keys=True); print(len(D),{k:v['st'] for k,v in D.items() if isinstance(v,dict) and v['st']!=200})
