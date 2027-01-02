from p8lib import *
g=G['orgs']['Gamma SA']['id']
o=a('GET','/admin/organizations/'+g); a('PATCH','/admin/organizations/'+g,{'registeredAddress':{'street':'ul. Nowa 9','city':'Kraków','postalCode':'30-001','country':'PL'}}); print('reg',a.st)
n=a('POST','/admin/organizations',{'name':'Epsilon GmbH','taxId':'PL5260001246','registeredAddress':{'street':'x 1','city':'Warszawa','postalCode':'00-002','country':'PL'},'status':'active','salesChannelIds':[G['ch0']]}); print(a.st)
if a.st<400:
    a('POST',f"/admin/organizations/{n['id']}/credit-limit",{'grantedAmount':700,'currency':'EUR'}); pv=a('POST',f"/admin/organizations/{n['id']}/merge-preview",{'loserId':G['orgs']['Delta SA']['id']}); print('REFUSALS',pv['refusals'])
    a('POST',f"/admin/organizations/{n['id']}/merges",{'loserId':G['orgs']['Delta SA']['id'],'acknowledgeIrreversible':True},ok=False); print('merge',a.st)
