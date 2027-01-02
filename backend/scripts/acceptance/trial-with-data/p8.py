from p6 import *
for o in a('GET','/admin/orders?pageSize=50'): print(o.get('businessId'),o['status'],o['paymentStatus'],o['total'])
A='Alfa Sp. z o.o.';C_='Gamma SA'
RS=[x['id'] for x in a('GET','/admin/returns/reasons') if x['appliesTo']=='return'][0]; RC=[x['id'] for x in a('GET','/admin/returns/reasons') if x['appliesTo']!='return'][0]
def done(key,org,items,pm='trial_gateway',pay=True,i=True):
    place(key,org,items,pm)
    if pay: (gw if pm=='trial_gateway' else paid)(key)
    if i: inv(key)
    if pay or pm=='credit_limit':
        st(key,'completed') if pay else st(key,'on_hold') 
def ret(key,kind='return',q=1,to=('received',),line=0):
    o=O[key]; b=bs.get(o['org']) or bs.setdefault(o['org'],buyer(G['orgs'][o['org']]['mail']))
    L={'orderItemId':o['items'][line][0],'quantity':q,'reasonId':RS if kind=='return' else RC,'description':'Trial '+kind}
    r=b('POST','/returns',{'orderId':o['id'],'kind':kind,'lines':[L]})
    if b.st!=201: print('RET FAIL',key); return None
    i=r['id']
    if to: a('POST',f'/admin/returns/{i}/authorize',{})
    for t in to or (): a('POST',f'/admin/returns/{i}/transition',{'to':t})
    return i
def settle(rid,label,typ,**kw):
    f=a('GET',f'/admin/returns/{rid}/settlement')
    lines=[{'returnCaseItemId':x['returnCaseItemId'],'approvedRefundAmount':x['defaultRefundAmount']} for x in f['items']]
    body={'resolutionType':typ,**({'lines':lines} if typ in('refund','credit') else {}),**kw}
    r=a('POST',f'/admin/returns/{rid}/settlement',body); print('settle',label,a.st,str(r)[:160]); G.setdefault('returns',{})[label]=rid
if __name__=='__main__':
    done('r_gw',A,[(18,3)]); i=ret('r_gw',q=1); settle(i,'refund gateway','refund')
    done('r_bank',C_,[(19,3)],pm='bank_transfer'); i=ret('r_bank'); settle(i,'refund transfer, paid out','refund'); a('PUT',f'/admin/returns/{i}/refund-payout',{'paidOut':True}); print('payout',a.st)
    done('r_bank2',C_,[(20,2)],pm='bank_transfer'); i=ret('r_bank2'); settle(i,'refund transfer, waiting','refund')
    done('r_credit',A,[(21,2)]); i=ret('r_credit'); settle(i,'credit','credit')
    done('r_repl',A,[(22,2)]); i=ret('r_repl','complaint'); settle(i,'replacement','replacement')
    done('r_rep',A,[(23,2)]); i=ret('r_rep','complaint'); settle(i,'repair','repair')
    save()
    done('r_open',C_,[(25,2)]); G['returns']['waiting']=ret('r_open',to=None)
    done('r_rej',C_,[(26,2)]); i=ret('r_rej',to=None); a('POST',f'/admin/returns/{i}/reject',{'reason':'trial'}); print('reject',a.st); G['returns']['rejected']=i
    save()
