from cl import *
import json
a=admin()
ch=a('GET','/admin/sales-channels'); ch=ch['items']; ch0=[c for c in ch if c['systemDefault']][0]['id']; allch=[c['id'] for c in ch]
G={'orgs':{},'ch0':ch0}
def org(name,tax,mail,cur,amt):
    o=a('POST','/admin/organizations',{'name':name,'taxId':tax,'registeredAddress':{'street':'ul. Prosta 1','city':'Warszawa','postalCode':'00-002','country':'PL'},'vatStatus':'vat_payer','status':'active','salesChannelIds':allch})
    oid=o['id']; m=a('POST',f'/admin/organizations/{oid}/members',{'email':mail,'firstName':'Jan','lastName':name.split()[0],'password':'Buyer-pass-2027'})
    print(name,oid,a.st,str(m)[:200])
    ad=[a('POST',f'/admin/organizations/{oid}/addresses',{'kind':k,'recipientName':name,'street':'ul. Prosta 1','city':'Warszawa','postalCode':'00-002','country':'PL','isDefault':True}) for k in('delivery','billing')]
    print(str(ad[0])[:200])
    if amt: print('limit',str(a('POST',f'/admin/organizations/{oid}/credit-limit',{'grantedAmount':amt,'currency':cur,'reason':'trial'}))[:200])
    G['orgs'][name]={'id':oid,'mail':mail,'cust':m.get('customerAccountId',m.get('id')),'d':ad[0]['id'],'b':ad[1]['id']}
org('Alfa Sp. z o.o.','PL5213003700','alfa@example.com','PLN',20000)
org('Beta GmbH','PL7740001454','beta@example.com','EUR',5000)
org('Gamma SA','PL5252248481','gamma@example.com',None,0)
org('Delta SA','PL6340135475','delta@example.com','PLN',3000)
json.dump(G,open('g.json','w'))
b=buyer('alfa@example.com'); print('login',b.st)
p=b('GET','/products?pageSize=5'); print(b.st,str(p)[:900])
for x in('/payment-methods','/delivery-methods'): print([(m['code'],m['id']) for m in b('GET',x)])
