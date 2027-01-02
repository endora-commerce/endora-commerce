from p8lib import *
a('POST','/admin/modules/forms/activation',{'active':True}); print(a.st)
f=a('GET','/admin/forms/'+G['form']); df=f['definition']; df['texts']['pl-PL'].update({'fields.f_name.label':'Imię','fields.f_mail.label':'E-mail'})
for k in('field.f_name.label','field.f_mail.label'): df['texts']['pl-PL'].pop(k,None)
r=a('PUT','/admin/forms/'+G['form'],{'expectedRevision':f['revision'],'definition':df}); r=a('POST','/admin/forms/'+G['form']+'/publish',{'expectedRevision':r.get('revision')}); print('publish',a.st)
g=G['orgs']['Gamma SA']['id']
m=a('POST',f'/admin/organizations/{g}/members',{'email':'forgotten2@example.com','firstName':'Olga','lastName':'Zapomniana','password':'Buyer-pass-2027'}); G['forgotten2']=m['id']
b=buyer('forgotten2@example.com'); import time
b('POST','/storefront/forms/'+G['form']+'/entries',{'values':{'name':'Olga Zapomniana','email':'forgotten2@example.com'}}); print('entry',b.st)
al=buyer('alfa@example.com'); al('POST','/storefront/forms/'+G['form']+'/entries',{'values':{'name':'Jan Alfa','email':'alfa@example.com'}}); print(al.st)
print(str(a('GET','/admin/forms/entries'))[:700]); save()
r=a('PUT','/admin/settings/customers.deletion_retention_days/value',{'scope':'all','value':1}); print('ret',a.st)
a('POST','/admin/modules/forms/activation',{'active':False}); a('DELETE','/admin/customers/'+G['forgotten2']); print('del',a.st)
