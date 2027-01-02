from cl import *
import sys
a=admin(); print(a('PATCH','/admin/me/preferred-language',{'preferredLanguage':sys.argv[1]}),a.st)
