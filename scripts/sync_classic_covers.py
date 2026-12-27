"""Cache the catalog's edition covers from Project Gutenberg's public mirrors."""
import hashlib
import json
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from http.client import HTTPSConnection, HTTPException
from threading import local
from urllib.parse import urlsplit
from urllib.request import getproxies, proxy_bypass

pool_state = local()


def fetch(url):
    parts = urlsplit(url)
    host = parts.hostname
    conn = getattr(pool_state, 'connection', None)
    if conn is None or host != pool_state.host:
        if conn:
            conn.close()
        proxy = getproxies().get('https')
        if proxy and not proxy_bypass(host):
            target = urlsplit(proxy)
            conn = HTTPSConnection(target.hostname, target.port, timeout=22)
            conn.set_tunnel(host)
        else:
            conn = HTTPSConnection(host, timeout=22)
        pool_state.connection, pool_state.host = conn, host
    conn.request('GET', parts.path, headers={'User-Agent':'ShuShuCatalog/1.0 (edition-cover mirror)'})
    with conn.getresponse() as response:
        if response.status == 429:
            time.sleep(15)
        if response.status != 200 or response.headers.get_content_type() != 'image/jpeg':
            raise ValueError(f'unexpected response {response.status}')
        return response.read(2000001)

MIRRORS = ('https://mirror.cs.odu.edu/gutenberg-epub/',
           'https://gutenberg.pglaf.org/cache/epub/')
ROOT = Path('public/classics/covers')
MANIFEST = Path('scripts/classics/covers.json')
LOG = Path('data/book-audit/cover-progress.json')
books = json.loads(Path('src/data/classics.json').read_bytes())
keys = [str(int(b['id'])) for b in books]
assert len(keys) == len(set(keys))
ROOT.mkdir(exist_ok=True, parents=True)
LOG.parent.mkdir(exist_ok=True, parents=True)
previous = {}
for path in (LOG, MANIFEST):
    if path.exists():
        previous.update(json.loads(path.read_bytes()))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def cover(k):
    target = ROOT / (k + '.jpg')
    suffix = f'{k}/pg{k}.cover.medium.jpg'
    old = previous.get(k, {})
    if target.exists() and old.get('url', '').endswith('/' + suffix) and old.get('sha256') == digest(target.read_bytes()):
        return old
    for i in range(4):
        if not hasattr(pool_state, 'mirror'):
            pool_state.mirror = int(k) % len(MIRRORS)
        base = MIRRORS[pool_state.mirror]
        try:
            url = base + suffix
            data = fetch(url)
            if not 1000 < len(data) <= 2000000 or not data.startswith(b'\xff\xd8\xff') or not data.endswith(b'\xff\xd9'):
                raise ValueError('unexpected cover response')
            tmp = target.with_suffix('.part')
            tmp.write_bytes(data)
            tmp.replace(target)
            return dict(url=url, sha256=digest(data))
        except (OSError, ValueError, HTTPException) as exc:
            pool_state.mirror = (pool_state.mirror + 1) % len(MIRRORS)
            if i == 3:
                raise
            time.sleep((6 if getattr(exc, 'code', 0) == 429 else 1) * (i+1))


def write(path, rows):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(rows, sort_keys=True, indent=1) + '\n', encoding='utf8')
    tmp.replace(path)


if __name__ == '__main__':
    rows = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        tasks = {pool.submit(cover, k):k for k in keys}
        for count, task in enumerate(as_completed(tasks), 1):
            key = tasks[task]
            try:
                rows[key] = task.result()
            except Exception as exc:
                print('Failed', key, str(exc)[:90], flush=True)
            if count % 20 == 0 or count == len(keys):
                write(LOG, {**previous, **rows})
                print(count, 'checked,', len(rows), 'verified', flush=True)
    if len(rows) != len(keys):
        raise SystemExit('Missing covers: ' + ','.join(sorted(set(keys)-set(rows))))
    write(MANIFEST, rows)
