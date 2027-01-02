from p8lib import *
for i in list(range(18,36))+[0,1]:
    r=a('PATCH','/admin/catalog/products/'+P[i],{'returnable':True})
print('returnable',a.st)
def w(k,i,org,typ=None,kind='return',pm='trial_gateway',pay=True,inv_=True,q=3,rq=1,label=None,**kw):
    if k in G.get('returns',{}): return G['returns'][k]
    done(k,org,[(i,q)],pm,pay,inv_)
    r=ret(k,kind,rq) if typ else None
    PMOF[r]=pm
    if typ: settle(r,label or k,typ,**kw)
    save(); return r
w('refund via gateway',18,A,'refund')
i=w('refund by transfer, paid out',19,C_,'refund',pm='bank_transfer'); a('PUT',f'/admin/returns/{i}/refund-payout',{'paidOut':True}); print('payout',a.st)
w('refund by transfer, waiting',20,C_,'refund',pm='bank_transfer')
w('credit',21,A,'credit')
w('replacement',22,A,'replacement','complaint')
w('repair',23,A,'repair','complaint')
w('unpaid, due lowered',24,A,'refund',pay=False,paymentNotRecorded='amount_due_lowered')
w('unpaid, due lowered, no invoice',25,C_,'refund',pay=False,inv_=False,paymentNotRecorded='amount_due_lowered')
w('unpaid transfer, due lowered',26,C_,'refund',pm='bank_transfer',pay=False,paymentNotRecorded='amount_due_lowered')
w('credit limit, returned',27,A,'refund',pm='credit_limit',pay=False,inv_=False)
w('settled outside',28,C_,'settled_outside')
w('everything returned',29,C_,'refund',rq=3)
done('waiting',C_,[(30,2)]); G['returns']['waiting']=ret('waiting',to=None)
done('received',C_,[(31,2)]); G['returns']['received']=ret('received')
done('rejected',C_,[(32,2)]); i=ret('rejected',to=None); a('POST',f'/admin/returns/{i}/reject',{'reason':'trial'}); print('reject',a.st); G['returns']['rejected']=i
# returned whole by marking
place('refunded by hand',C_,[(33,1)]); paid('refunded by hand'); a('POST',f"/admin/orders/{O['refunded by hand']['id']}/payment-status",{'to':'refunded','reason':'trial'}); print('refunded',a.st)
save()
