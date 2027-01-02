from cl import *
import json
a=admin(); G=json.load(open('g.json'))
a('PUT','/admin/delivery-methods/courier',{'name':{'en-US':'Courier','pl-PL':'Kurier'},'cost':15,'currency':'PLN','adapter':'manual_courier','status':'active'})
b=buyer('alfa@example.com')
pr=[p for p in b('GET','/catalog/products?pageSize=30') if p['type']=='simple']; print(len(pr),json.dumps(pr[1])[:700])
PM={m['code']:m['id'] for m in b('GET','/payment-methods')}; DM={m['code']:m['id'] for m in b('GET','/delivery-methods')}; print(DM)
G.update(pm=PM,dm=DM,products=[p['id'] for p in pr]); json.dump(G,open('g.json','w'))
r=b('POST','/cart/items',{'productId':pr[1]['id'],'quantity':3}); print(b.st,str(r)[:1200])
o=G['orgs']['Alfa Sp. z o.o.']
r=b('POST','/orders',{'deliveryAddressId':o['d'],'billingAddressId':o['b'],'deliveryMethodId':DM.get('courier',DM['in_person_pickup']),'paymentMethodId':PM['trial_gateway']}); print(b.st,json.dumps(r)[:2500])
