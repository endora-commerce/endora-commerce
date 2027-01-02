import json,sys,re
d=json.load(open('/tmp/trial/oa.json'));C=d.get('components',{}).get('schemas',{})
def sh(s,dep=0):
    if not isinstance(s,dict): return '?'
    if '$ref' in s: return sh(C.get(s['$ref'].split('/')[-1],{}),dep)
    for k in('anyOf','oneOf','allOf'):
        if k in s: return ' | '.join(sh(x,dep) for x in s[k][:6])
    if 'const' in s: return json.dumps(s['const'])
    if 'enum' in s: return '/'.join(map(str,s['enum'][:14]))
    t=s.get('type')
    if t=='object' or 'properties' in s:
        if dep>4: return '{…}'
        r=set(s.get('required',[])); return '{'+', '.join(k+('' if k in r else '?')+': '+sh(v,dep+1) for k,v in s.get('properties',{}).items())+'}'
    if t=='array': return '['+sh(s.get('items',{}),dep+1)+']'
    return str(t)+(':'+s['format'] if 'format' in s else '')
pat=re.compile(sys.argv[1]);full=len(sys.argv)>2
for p,ms in sorted(d['paths'].items()):
    for m,o in ms.items():
        if pat.search(m.upper()+' '+p):
            print(m.upper(),p,'|',o.get('summary','')[:70])
            if full:
                b=o.get('requestBody',{}).get('content',{}).get('application/json',{}).get('schema')
                if b: print('    ',sh(b)[:int(sys.argv[2])])
