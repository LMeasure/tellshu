"""Print a candidate source record. No network or catalog writes."""
import argparse
import hashlib
import json
import re
from pathlib import Path

TOKEN = re.compile("[A-Za-z]+(?:['’-][A-Za-z]+)*")
START = re.compile(r'^[ \t]*(?:\*{3}\s*START OF (?:THIS|THE) PROJECT GUTENBERG.*|\*END[* ]THE SMALL PRINT! FOR PUBLIC DOMAIN ETEXTS.*)$', re.I | re.M)
END = re.compile(r'^[ \t]*\*{3}\s*END OF (?:(?:THIS|THE) )?PROJECT GUTENBERG.*$', re.I | re.M)
LEGACY = re.compile(r'^[ \t]*(?:The )?End of (?:(?:The |this )?Project Gutenberg|this etext of).*$', re.I | re.M)


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def measure(key, raw, repo, name, encoding, markers=None, keep_last=False):
    check(repo.startswith('GITenberg/') and repo.endswith('_' + key) and
          re.fullmatch(r'GITenberg/[A-Za-z0-9._-]+', repo), 'Check repository and book ID')
    check(name in {key + ending for ending in ('.txt', '-0.txt', '-8.txt')}, 'Check source file name')
    check(encoding != 'cp437' or key == '2401', 'Review decoder support before continuing')
    text = raw.decode(encoding, errors='strict').lstrip('\ufeff').replace('\r', '')
    check('�' not in text and '\0' not in text, 'Invalid text')
    if markers:
        check(len(markers) == 2 and all(markers), 'Need two edition markers')
        opening, closing = markers
    else:
        a = START.search(text)
        ends = list(END.finditer(text)) or list(LEGACY.finditer(text))
        check(a and len(ends) == 1, 'Need manual boundary review')
        opening, closing = a.group(), ends[0].group()
    left, right = text.find(opening), text.rfind(closing)
    check(0 <= left < right and right > left + len(opening), 'Missing or reversed edition markers')
    header = text[:left]
    check(re.search(r'(?:#|no\.?|number)\s*0*' + key + r'\b', header, re.I), 'Header ID mismatch')
    check(not re.search(r'copyrighted project gutenberg|copyrighted material|permission of the copyright holder', header, re.I), 'Restricted edition')
    body = text[left + len(opening):right + (len(closing) if keep_last else 0)].strip().strip('\ufeff').strip()
    words = TOKEN.findall(body)
    check(len(words) >= 500, 'Short or non-text edition requires editorial review')
    digest = hashlib.sha1(b'blob %d\0' % len(raw) + raw).hexdigest()
    record = dict(repo=repo, p=name, enc=encoding, sha=digest, words=len(words),
                  unique=len({w.lower() for w in words}), markers=[opening, closing])
    if keep_last:
        record['keepLast'] = True
    return record, hashlib.sha256(body.encode()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('id', type=int)
    parser.add_argument('file', type=Path, help='Unmodified mirror bytes, including header and footer')
    parser.add_argument('--repo')
    parser.add_argument('--encoding', choices=['utf-8', 'windows-1252', 'cp437'])
    parser.add_argument('--candidate', action='store_true', help='Measure changed source without accepting it')
    args = parser.parse_args()
    key = str(args.id)
    current = json.loads(Path('scripts/classics/sources.json').read_bytes()).get(key, {})
    repo = args.repo or current.get('repo')
    check(repo, 'Pass --repo GITenberg/<name>_<number>')
    existing = current if not args.candidate else {}
    record, digest = measure(key, args.file.read_bytes(), repo, args.file.name,
                             args.encoding or current.get('enc', 'utf-8'),
                             existing.get('markers'), existing.get('keepLast', False))
    if existing.get('sha'):
        for field in ('repo', 'p', 'enc', 'sha', 'words', 'unique'):
            check(existing[field] == record[field], f'Changed {field}, review edition')
        if existing.get('local'):
            check(existing['digest'] == digest, 'Local edition changed')
    print(json.dumps({key: record, 'bodySha256': digest}, ensure_ascii=False))


if __name__ == '__main__':
    main()
