from p8lib import *
# custom order status in use, later deleted
r=a('POST','/admin/orders/statuses',{'code':'packing','name':{'en':'Packing','pl':'Pakowanie'},'defaultName':'Packing','color':'#123456'}); print('status',a.st)
a('PUT','/admin/orders/transitions',{'add':[{'fromStatusCode':'processing','toStatusCode':'packing'},{'fromStatusCode':'packing','toStatusCode':'shipment_ready'}]}); print('tr',a.st)
place('packing',A,[(0,1)],pm='trial_gateway'); gw('packing'); st('packing','processing','packing')
a('DELETE','/admin/orders/statuses/packing'); print('delete status in use',a.st)
# paid by hand and through the gateway
place('hand and gateway',C_,[(1,1)],pm='trial_gateway'); paid('hand and gateway'); gw('hand and gateway'); print('receive after hand',a.st)
# merge of two organizations with limits in different currencies
go=G['orgs']; d=go['Delta SA']['id']; be=go['Beta GmbH']['id']
pv=a('POST',f'/admin/organizations/{d}/merge-preview',{'loserId':be}); print('preview',a.st,str(pv)[:900])
save()
# retail customer to be anonymised
n=C(); r=n('POST','/customers/register',{'email':'forgotten@example.com','password':'Buyer-pass-2027','firstName':'Ewa','lastName':'Zapomniana','acceptedTermsVersion':'1'}); print('register',n.st,str(r)[:300])
f=a('POST','/admin/forms',{'name':'Ask us','key':'ask-us','defaultLanguage':'pl-PL'}); print('form',a.st,str(f)[:1500]); G['form']=f.get('id'); save()
