from cl import *
import json,sys
a=admin(); G=json.load(open('g.json')); P=G['products']; O=G.setdefault('orders',{})
bs={}
def place(key,org,items,pm='bank_transfer',dm='courier',code=None,note=None):
    o=G['orgs'][org]; b=bs.get(org) or bs.setdefault(org,buyer(o['mail']))
    for i,q in items: b('POST','/cart/items',{'productId':P[i],'quantity':q})
    if code: r=b('POST','/cart/coupon',{'code':code}); print('  coupon',b.st)
    d={'deliveryAddressId':o['d'],'billingAddressId':o['b'],'deliveryMethodId':G['dm'][dm],'paymentMethodId':G['pm'][pm]}
    if code: d['promotionCode']=code
    if note: d['customerNote']=note
    r=b('POST','/orders',d); 
    if b.st!=201: print('FAIL',key); return None
    na=r.get('nextAction') or {}; pay=None
    if 'payment=' in (na.get('url') or ''): pay=na['url'].split('payment=')[1].split('&')[0]
    O[key]={'id':r['id'],'total':r['total'],'cur':r['currency'],'pay':pay,'org':org,'items':[(i['id'],i['quantity'],i['unitPrice']) for i in r['items']]}
    print(key,r['businessId'],r['total'],r['currency'],r['status'],r['paymentStatus'],'promo',len(r['appliedPromotions'])); return O[key]
def st(key,*to):
    for t in to:
        r=a('POST',f"/admin/orders/{O[key]['id']}/status",{'to':t,'reason':'trial'})
        if a.st>=400: break
def paid(key,why='transfer booked'): a('POST',f"/admin/orders/{O[key]['id']}/payment-status",{'to':'paid','reason':why})
def gw(key,outcome='success',amount=None):
    o=O[key]; a('POST','/payments/receive',{'paymentId':o['pay'],'outcome':outcome,'amount':amount if amount is not None else o['total'],'currency':o['cur'],'externalReference':'trial-'+key})
def inv(key,kind='invoice'): a('POST',f"/admin/orders/{O[key]['id']}/invoices",{'kind':kind}); print('  invoice',key,a.st)
def save(): json.dump(G,open('g.json','w'))
