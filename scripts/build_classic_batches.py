"""Build by Gutenberg ID. Inputs include pinned source metadata and editorial PSV."""
import hashlib
import json
import re
from pathlib import Path

data = Path('src/data')
src = Path('scripts/classics')
out = data / 'classicBatches'


def read(path):
    return json.loads(path.read_bytes())


def dump(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1) + '\n', encoding='utf8', newline='\n')


def rows(path):
    for line in path.read_text('utf-8-sig').splitlines():
        parts = line.split('|')
        assert all(x.strip() == x and x for x in parts), (path, line)
        yield parts


def level(b, meta):
    # Editorial bands, not CEFR. Short poems and older drama can be difficult.
    k = b['id']
    if k in {11, 12, 215, 236, 877, 1952, 2627, 6074, 9241, 9243, 2532, 3544, 84, 201}:
        return 2
    if k in {135, 4300, 145, 2600, 1080, 1065, 1063, 1064} or b['author'].startswith(
        ('Shakespeare,', 'Milton,', 'Joyce,', 'Kant,', 'Homer', 'Virgil', 'Plato', 'Aristotle', 'Nietzsche,')
    ):
        return 3
    n = meta.get('words')
    if not n:
        return 0
    if b['batch'] in (8, 9) or n >= 120000 or meta['unique'] >= 10000:
        return 3
    if n < 16000 and meta['unique'] < 2700 and b['batch'] in (2, 3, 7, 10):
        return 1
    return 2


books = read(data / 'classics.json')
by_id = {str(b['id']): b for b in books}
sources = read(src / 'sources.json')
assert len(books) == len(by_id)
assert set(sources) == {k for k, b in by_id.items() if b['batch'] != 1}
authors = read(data / 'classicAuthors.json')
samples = read(data / 'classicSamples.json')
seen = set()
for path in sorted(src.glob('authors*.psv')):
    for key, name, bio in rows(path):
        assert key not in seen and key in {b['author'] for b in books}
        seen.add(key)
        authors[key] = [name, bio]

sample_ids = set()
for k, en, zh, word in rows(src / 'samples.psv'):
    assert k not in sample_ids and sources[k].get('local')
    assert re.search(r'\b' + re.escape(word) + r'\b', en)
    sample_ids.add(k)
    samples[k] = dict(en=en, zh=zh, word=word)
assert sample_ids == {k for k, m in sources.items() if m.get('local')}

batches = {}
for path in sorted(src.glob('batch*.psv')):
    n = int(path.stem[5:])
    group = {}
    for k, zh, question in rows(path):
        b = by_id[k]
        assert k not in group and b['batch'] == n and b['author'] in authors, k
        b['zh'] = zh
        m = sources[k]
        if 'words' in m:
            assert 0 < m['unique'] <= m['words'] and m['words'] >= 500, k
            assert m['repo'].startswith('GITenberg/') and m['repo'].endswith('_' + k)
            assert m['p'] in (k + '.txt', k + '-0.txt', k + '-8.txt')
            assert re.fullmatch('[a-f0-9]{40}', m['sha'])
            assert m['enc'] in ('utf-8', 'windows-1252', 'cp437')
            if m['enc']=='cp437':
                assert k=='2401'
            if 'markers' in m:
                assert len(m['markers'])==2 and all(m['markers'])
        else:
            assert m.get('reason') in {'notice', 'boundary', 'id', 'missing', 'error', 'short'}
        if m.get('local'):
            t = Path(f'public/classics/{k}.txt').read_text('utf8')
            assert hashlib.sha256(t.encode()).hexdigest() == m['digest'], k
            assert samples[k]['en'] in re.sub(r'\s+', ' ', t), k
            assert len(re.findall("[A-Za-z]+(?:['’-][A-Za-z]+)*", t)) == m['words']
        group[k] = dict(guide=question, level=level(b, m), **m)
    assert set(group) == {k for k, b in by_id.items() if b['batch'] == n}
    batches[n] = group

assert batches
out.mkdir(exist_ok=True)
for n, group in batches.items():
    dump(out / f'{n}.json', group)
imports = [f"import b{n} from './{n}.json'" for n in sorted(batches)]
exports = 'export default [' + ', '.join(f'b{n}' for n in sorted(batches)) + ']'
(out / 'index.ts').write_text('\n'.join(imports + [exports, '']), encoding='utf8', newline='\n')
dump(data / 'classics.json', books)
dump(data / 'classicAuthors.json', authors)
dump(data / 'classicSamples.json', samples)
combined = read(data / 'first100.json')
for group in batches.values():
    combined.update(group)
dump(data / 'classicLocalIds.json', sorted(int(k) for k, g in combined.items() if g.get('local')))
print('Built batches', sorted(batches), 'authors', len(authors), 'samples', len(samples))
