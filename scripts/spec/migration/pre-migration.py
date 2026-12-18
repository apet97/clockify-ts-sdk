"""Reproduce the earlier public surface and source lines before changing generators.
Reads only tracked blobs at the supplied immutable heads. No application data.
Usage: python3 -I pre-migration.py <C repo> <A repo> <C rev> <A rev> [--full] [--save]
Without --save the manifest must equal the frozen file in spec/migration."""
from pathlib import Path
import subprocess,sys,hashlib,json,re
from functools import cache
runs=Path(__file__).resolve().parents[3]/'spec'/'migration'
repos={'C':Path(sys.argv[1]).resolve(),'A':Path(sys.argv[2]).resolve()}
initial={'C':'d700d3a4923dadbab56b8841cf1c2d81612e626f','A':'c892d326249e063c6d5746c412b5390128440b67'}
def git(r,*args):
    return subprocess.check_output(['git','-C',repos[r],*args])
def resolve(r,rev):
    value=git(r,'rev-parse','--verify',rev+'^{commit}').decode().strip()
    assert re.fullmatch('[0-9a-f]{40}',value)
    return value
heads={r:resolve(r,rev) for r,rev in zip(('C','A'),sys.argv[3:5],strict=True)}
def digest(raw):return hashlib.sha256(raw).hexdigest()
@cache
def blob(r,rev,name):
    assert not name.startswith('/') and '..' not in name.split('/')
    return git(r,'show',rev+':'+name)
def report(r,name):
    data=blob(r,initial[r],name)
    assert blob(r,heads[r],name)==data,(r,name+' changed relative to initial surface')
    return {'path':name,'bytes':len(data),'sha256':digest(data)}
def inventory(r,pattern):
    return [name for name in git(r,'ls-tree','-r','--name-only',initial[r]).decode().splitlines() if re.fullmatch(pattern,name)]
parts={
 'C':inventory('C',r'spec/surface/(?!go-mcp-verification).*\.json|wrapper/(internal/capability-data|operations-data|addon-scopes-data)\.ts|scripts/(lib/operation-policy|generate-capabilities)\.mjs|(?:wrapper|cli|mcp|testkit)/package.json'),
 'A':inventory('A',r'addon-sdk/(public-api.snapshot.md|package.json|src/clockify/generated/.*\.ts)|create-clockify-addon/package.json')
}
assert 'spec/surface/sdk-public-api.json' in parts['C']
assert 'wrapper/internal/capability-data.ts' in parts['C']
assert 'addon-sdk/public-api.snapshot.md' in parts['A']
assert 'addon-sdk/src/clockify/generated/v1_6.ts' in parts['A']
api=json.loads(blob('C',initial['C'],'spec/surface/sdk-public-api.json'))
print('C',len(api['rootSymbols']),'root symbols',len(api['subpaths']),'subpaths')
a=blob('A',initial['A'],'addon-sdk/public-api.snapshot.md').decode()
print('A',len(re.findall(r'^## ',a,re.M)),'entry sections',len(re.findall(r'^### ',a,re.M)),'declaration sections')
policies=json.loads(blob('C',heads['C'],'spec/model/policies.json'))['policies']
locators=[]
for p in policies:
    for s in p['source']:
        r,name,i=s['repo'],s['file'],s['line']
        assert r in repos and i>0
        data=blob(r,initial[r],name)
        line=data.decode().splitlines()[i-1].strip()
        assert line and digest(line.encode())==s['hash'],(p['id'],r,name,i)
        locators.append(dict(policy=p['id'],**s))
callers={r:sorted(set(s['file'] for s in locators if s['repo']==r)) for r in repos}
print('policies',len(policies),'references',len(locators),'separate lines',len(set((s['repo'],s['file'],s['line']) for s in locators)))
res={}
for r in repos:
    res[r]={'initial':initial[r],'checked':heads[r],'surfaces':[report(r,name) for name in sorted(parts[r])],'callers':[report(r,name) for name in callers[r]]}
    print(r, len(parts[r]),'surfaces',len(callers[r]),'callers identical')
payload={'repos':res,'policies':len(policies),'anchors':locators}
encoded=(json.dumps(payload,sort_keys=True,indent=2)+'\n').encode()
print('manifest',len(encoded),'bytes',digest(encoded))
out=runs/('pre-migration-final.json' if '--full' in sys.argv[5:] else 'pre-migration.json')
if '--full' in sys.argv[5:]:
    prior=json.loads((runs/'pre-migration.json').read_text())
    assert all(a in locators for a in prior['anchors']), "a historical caller was lost"
    assert all(prior['repos'][r]['surfaces']==res[r]['surfaces'] for r in repos)
    for r in repos:assert all(c in res[r]['callers'] for c in prior['repos'][r]['callers'])
    print('Original anchors, source blobs and public references retained.')
if '--save' in sys.argv[5:]:out.write_bytes(encoded)
else:assert out.read_bytes()==encoded,'manifest differs from '+out.name
