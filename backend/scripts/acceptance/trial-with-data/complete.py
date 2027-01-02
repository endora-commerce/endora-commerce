from cl import *
import sys
a=admin()
for t in('processing','shipment_ready','shipment_sent','completed') : a('POST',f'/admin/orders/{sys.argv[1]}/status',{'to':t},ok=False)
print(a('GET','/admin/orders/'+sys.argv[1])['status'])
