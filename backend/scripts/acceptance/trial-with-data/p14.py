from p8lib import *
print([r.get('failureCode') for r in a('GET','/admin/product-feeds/'+G['feeds']['By hand']+'/runs')])
al=buyer('alfa@example.com'); o=O['unpaid, due lowered']
r=al('POST',f"/orders/{o['id']}/payments/retry"); print('retry',al.st,json.dumps(r)[:400])
pay=r['paymentId']; due=al('GET','/orders/'+o['id']).get('amountDue'); print(due)
a('POST','/payments/receive',{'paymentId':pay,'outcome':'success','amount':due['due'],'currency':'PLN','externalReference':'rest'}); x=al('GET','/orders/'+o['id']); print(x['paymentStatus'],x.get('amountDue'),x['status'])
print('hand pays',[ (p['status'],p['closable'],p['amount']) for p in a('GET',f"/admin/orders/{O['hand and gateway']['id']}/payments")])
# settle an old waiting case on the new release
i=G['returns']['received']; PMOF[i]='trial_gateway'; settle(i,'received','refund')
al('POST','/cart/items',{'productId':P[17],'quantity':3}); r=al('POST','/cart/coupon',{'code':'FREEDEL'}); print('freedel',al.st); r=al('GET','/cart'); print(r['subtotal'],r['appliedPromotions'])
p=a('GET','/admin/promotions/'+G['promos']['Free delivery with dates']); print(json.dumps(p)[:900])
save()
