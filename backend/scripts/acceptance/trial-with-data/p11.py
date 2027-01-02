from p8lib import *
import re
r=a('POST','/admin/orders/statuses',{'code':'obsolete','name':{'en':'Obsolete','pl':'Zbędny'},'defaultName':'Obsolete'})
gwm={'name':{'en-US':'Old payment','pl-PL':'Stara płatność'},'kind':'gateway','adapter':'payment_trial','status':'inactive','statusOnPending':'new','statusOnSuccess':'paid','statusOnFailure':'obsolete'}
a('PUT','/admin/payment-methods/old_gateway',gwm); print('pm',a.st); a('DELETE','/admin/orders/statuses/obsolete'); print('delete status',a.st)
go=G['orgs']; d=go['Delta SA']['id']; be=go['Beta GmbH']['id']
pv=a('POST',f'/admin/organizations/{d}/merge-preview',{'loserId':be}); print([p for p in pv['participants'] if 'credit' in p['moduleId']])
r=a('POST',f'/admin/organizations/{d}/merges',{'loserId':be,'acknowledgeIrreversible':True}); print('merge',a.st,str(r)[:300]); print('limit after',a('GET',f'/admin/organizations/{d}/credit-limit'))
g=go['Gamma SA']['id']
m=a('POST',f'/admin/organizations/{g}/members',{'email':'forgotten@example.com','firstName':'Ewa','lastName':'Zapomniana','password':'Buyer-pass-2027'}); print('member',a.st); G['forgotten']=m.get('id')
f=a('POST','/admin/forms',{'name':'Ask us','key':'ask_us','defaultLanguage':'pl-PL'}); print('form',a.st,json.dumps(f,ensure_ascii=False)[:2500]); G['form']=f.get('id'); save()
