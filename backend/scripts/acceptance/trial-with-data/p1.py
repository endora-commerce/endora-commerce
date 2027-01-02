from cl import *
a=admin()
ch=a('GET','/admin/sales-channels'); ch=ch.get('items',ch) if isinstance(ch,dict) else ch
ch0=[c for c in ch if c['systemDefault']][0]['id']; allch=[c['id'] for c in ch]
a('PUT','/admin/payment-methods/trial_gateway',{'name':{'en-US':'Online payment','pl-PL':'Płatność online'},'kind':'gateway','adapter':'payment_trial','status':'active','statusOnPending':'new','statusOnSuccess':'paid','statusOnFailure':'on_hold'})
a('PUT','/admin/delivery-methods/courier',{'name':{'en-US':'Courier','pl-PL':'Kurier'},'cost':15,'currency':'PLN','status':'active'})
print('pm',a.st)
for c,v in [('invoices.seller.tax_id','5260250274'),('invoices.seller.company_data',{'legalName':'Example Seller Sp. z o.o.','addressLine1':'ul. Testowa 2','postalCode':'00-001','city':'Warszawa','country':'PL','bankName':'Example Bank','bankAccount':'00 1234 5678 0000 0000 0000 0000','swift':'EXMPPLPW'})]:
    d=a('GET','/admin/settings/'+c); print(c,str(d)[:400])
    print(str(a('PUT','/admin/settings/'+c+'/value',{'scope':'all','value':v}))[:200])
