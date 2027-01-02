from p6 import *
A='Alfa Sp. z o.o.';C_='Gamma SA'
RS=[x['id'] for x in a('GET','/admin/returns/reasons') if x['appliesTo']=='return'][0]; RC=[x['id'] for x in a('GET','/admin/returns/reasons') if x['appliesTo']!='return'][0]
def done(key,org,items,pm='trial_gateway',pay=True,i=True):
    place(key,org,items,pm)
    if pay: (gw if pm=='trial_gateway' else paid)(key)
    if i: inv(key)
    if pay and pm!='trial_gateway': st(key,'paid')
    if pay: st(key,'completed')
    else: st(key,'paid','completed')
def ret(key,kind='return',q=1,to=('received',),line=0):
    o=O[key]; b=bs.get(o['org']) or bs.setdefault(o['org'],buyer(G['orgs'][o['org']]['mail']))
    L={'orderItemId':o['items'][line][0],'quantity':q,'reasonId':RS if kind=='return' else RC,'description':'Trial '+kind}
    r=b('POST','/returns',{'orderId':o['id'],'kind':kind,'lines':[L]})
    if b.st!=201: print('RET FAIL',key); return None
    i=r['id']
    if to: a('POST',f'/admin/returns/{i}/authorize',{})
    for t in to or (): a('POST',f'/admin/returns/{i}/transition',{'to':t})
    return i
PMOF={}
def settle(rid,label,typ,**kw):
    f=a('GET',f'/admin/returns/{rid}/settlement')
    lines=[{'returnCaseItemId':x['returnCaseItemId'],'approvedRefundAmount':x['defaultRefundAmount']} for x in f['items']]
    body={'resolutionType':typ,**({'lines':lines} if typ in('refund','credit') else {}),**({'refundPaymentMethodId':G['pm'][PMOF[rid]]} if typ=='refund' and 'paymentNotRecorded' not in kw else {}),**kw}
    r=a('POST',f'/admin/returns/{rid}/settlement',body); print('settle',label,a.st,str(r)[:160]); G.setdefault('returns',{})[label]=rid
