import json,sys
d=json.load(open('/tmp/trial/oa.json')); d=d.get('data',d)
def r(s,depth=0):
    if depth>6: return '…'
    if '$ref' in s:
        n=d
        for k in s['$ref'][2:].split('/'): n=n[k]
        return r(n,depth+1)
    for k in('anyOf','oneOf'):
        if k in s: return ' | '.join(str(r(x,depth+1)) for x in s[k])
    if 'allOf' in s: return [r(x,depth+1) for x in s['allOf']]
    if 'const' in s: return repr(s['const'])
    if 'enum' in s: return '/'.join(map(str,s['enum']))
    if s.get('type')=='object' or 'properties' in s:
        q=s.get('required',[]); return {k+('' if k in q else '?'):r(v,depth+1) for k,v in s.get('properties',{}).items()}
    if s.get('type')=='array': return [r(s.get('items',{}),depth+1)]
    return s.get('type','any')
for a in sys.argv[1:]:
    m,p=a.split(' ')
    o=d['paths'].get('/api/v1'+p,{}).get(m.lower())
    print('##',a, 'MISSING' if not o else ''); 
    if o: print(json.dumps(r(o.get('requestBody',{}).get('content',{}).get('application/json',{}).get('schema',{})),ensure_ascii=False)[:2600])
