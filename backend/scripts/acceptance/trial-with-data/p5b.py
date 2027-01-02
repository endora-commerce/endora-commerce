from cl import *
import json
a=admin(); G=json.load(open('g.json')); P=G['products']
O=G.setdefault('orders',{}); R=G.setdefault('returns',{})
# promotions
PR=G.setdefault('promos',{})
def promo(k,**b):
    r=a('POST','/admin/promotions',{'name':k,**b}); PR[k]=r.get('id'); print('promo',k,a.st); return r
promo('Automatic 5%',action={'type':'percentage_off_cart','percent':5},isActive=True,priority=5,rule={'kind':'group','op':'AND','children':[{'kind':'condition','field':{'kind':'builtin','key':'cartTotal'},'op':'gte','values':[5000]}]})
# feeds
T=a('GET','/admin/feed-templates')
for i,(n,s) in enumerate([('Daily feed',{'cron':'0 4 * * *','timezone':'Europe/Warsaw'}),('Hourly feed',{'cron':'15 * * * *','timezone':'UTC'}),('By hand',None)]):
    f=a('POST','/admin/product-feeds',{'name':n,'slug':n.lower().replace(' ','-'),'feedTemplateId':T[i]['id'],'salesChannelId':G['ch0'],'languageCode':'pl-PL','currencyCode':'PLN','pricePresentation':'gross','taxCountry':'PL','schedule':s}); print('feed',n,a.st,str(f)[:200]); G.setdefault('feeds',{})[n]=f.get('id')
if G['feeds'].get('By hand'): print(a('POST',f"/admin/product-feeds/{G['feeds']['By hand']}/generate"))
json.dump(G,open('g.json','w'))
