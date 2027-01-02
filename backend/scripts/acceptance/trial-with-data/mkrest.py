from p8lib import *
import sys
k='walk '+sys.argv[1]; done(k,C_,[(25,2)],'trial_gateway',False,False); i=ret(k); settle(i,k,'refund',paymentNotRecorded='amount_due_lowered'); save(); print('ID',O[k]['id'])
