import hashlib
import json
import re
import subprocess
import sys
from urllib.error import HTTPError
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
from pathlib import Path
from urllib.request import Request,urlopen

out=Path(__file__).resolve().parent
version='0.1.66'
expected_commit=sys.argv[1]
metadata_only=sys.argv[2:] == ['--metadata-only']
assert not sys.argv[2:] or metadata_only
assert re.fullmatch('[0-9a-f]{40}',expected_commit)
base='https://api.github.com/repos/advnljs/pSpore'
def get(url):
    return urlopen(Request(url,headers={'User-Agent':'pSpore-public-release-audit','Cache-Control':'no-cache'}),timeout=90)
def json_at(url):
    try:
        with get(url) as response:
            return json.load(response)
    except HTTPError as error:
        prefix='https://api.github.com/'
        if error.code not in (403,429) or not url.startswith(prefix):
            raise
        return json.loads(subprocess.check_output(['gh','api',url[len(prefix):]],text=True))
with get(f'https://github.com/advnljs/pSpore/releases/tag/v{version}') as public:
    assert public.status==200
release=json_at(f'{base}/releases/tags/v{version}')
assert not release['draft'] and not release['prerelease'] and release['published_at']
tag=json_at(f'{base}/git/ref/tags/v{version}')['object']
assert tag['type']=='tag'
commit=json_at(tag['url'])['object']
assert commit['type']=='commit' and commit['sha']==expected_commit
expected={f'linux-{arch}-pspore-{version}' for arch in ['x64','arm64']}
expected.update(f'{platform}-pspore-desktop-{version}{suffix}.zip' for platform in ['linux-x64','linux-arm64','windows-x64'] for suffix in ['','-overlay'])
assets={item['name']:item for item in release['assets']}
assert len(release['assets'])==16 and set(assets)==expected|{n+'.sha256' for n in expected}
for n, item in assets.items():
    assert item['state']=='uploaded' and (item['label'] or n)==n and item['size']>0
    assert re.fullmatch(r'sha256:[0-9a-f]{64}',item['digest'])
if metadata_only:
    print(release['html_url'], commit['sha'], len(assets), release['published_at'])
    sys.exit(0)
def verify(n):
    item,side=assets[n],assets[n+'.sha256']
    with get(side['browser_download_url']) as res:
        raw=res.read()
    assert len(raw)==side['size'] and 'sha256:'+hashlib.sha256(raw).hexdigest()==side['digest']
    checksum,filename=raw.decode().split()
    assert n==filename.lstrip('*') and item['digest']=='sha256:'+checksum
    h=hashlib.sha256()
    measured=0
    with get(item['browser_download_url']) as incoming:
        while chunk:=incoming.read(1024*1024):
            h.update(chunk)
            measured+=len(chunk)
    assert measured==item['size'] and h.hexdigest()==checksum, n
    return n,{'visibleLabel':item['label'] or n,'size':item['size'],'sha256':checksum,'publicSidecarVerified':True,'streamedHere':True}
with ThreadPoolExecutor(max_workers=3) as pool:
    results=dict(pool.map(verify,sorted(expected)))
report={'tag':release['tag_name'],'commit':commit['sha'],'release':release['html_url'],'publishedAt':release['published_at'],'verifiedAt':datetime.now(timezone.utc).isoformat(),'count':len(assets),'payloads':results}
(out/'public-assets.json').write_text(json.dumps(report,indent=2)+'\n')
print(report['release'],report['count'],report['publishedAt'])
