"""Extract short aligned sentences from local UN v1.0 volumes, retaining line IDs."""
import argparse, io, json, re, tarfile, tempfile
from pathlib import Path

class Volumes:
    def __init__(self, paths):
        self.parts = iter(paths)
        self.file = next(self.parts).open('rb')

    def read(self, n):
        data = self.file.read(n)
        while len(data) < n:
            path = next(self.parts, None)
            if not path:
                break
            self.file.close()
            self.file = path.open('rb')
            data += self.file.read(n-len(data))
        return data

def extract(folder, dest, extended=False, long_form=False):
    files = sorted(folder.glob('UNv1.0.en-zh.tar.gz.*'))
    stream = Volumes(files)
    with tempfile.TemporaryFile() as first, tarfile.open(fileobj=stream, mode='r|gz',bufsize=1024*1024) as archive:
        lang = None
        for member in archive:
            if Path(member.name).name not in ('UNv1.0.en-zh.en','UNv1.0.en-zh.zh'):
                continue
            print(member.name, flush=True)
            source = archive.extractfile(member)
            if not lang:
                lang = member.name[-2:]
                import shutil
                shutil.copyfileobj(source, first, 1024*1024)
                first.seek(0)
                continue
            if member.name.endswith(lang):
                raise ValueError('Duplicate language')
            seen = set()
            with dest.open('x', encoding='utf8') as out:
                for i,(a,b) in enumerate(zip(first,source,strict=True),1):
                    en, zh = (a,b) if lang=='en' else (b,a)
                    if not 24<=len(en)<=(245 if long_form else 185 if extended else 140) or not 20<=len(zh)<=(340 if long_form else 245 if extended else 180) or not en.rstrip().endswith(b'.'):
                        continue
                    en,zh = en.decode().strip(),zh.decode().strip()
                    if not re.fullmatch((r"[A-Z][a-z]+ [a-zA-Z ,’'0-9:-]+[a-z]\." if extended else r"[A-Z][a-z]+ [a-zA-Z ,'-]+[a-z]\."),en) or not zh.endswith('。'):
                        continue
                    words = set(re.findall(r"[a-z]+(?:['-][a-z]+)*",en.lower()))
                    if not 5<=len(en.split())<=(35 if long_form else 27 if extended else 19) or not words-seen or not re.search('[一-龥]',zh):
                        continue
                    if long_form and (re.findall('[0-9]+',en)!=re.findall('[0-9]+',zh) or '：' in zh or '。' in zh[:-1] or ':' in en):
                        continue
                    seen.update(words)
                    print(json.dumps([en,zh,i],ensure_ascii=False),file=out)
            print(i,len(seen))
            return
    raise ValueError('Missing language file')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('dest',type=Path)
    parser.add_argument('--extended', action='store_true')
    parser.add_argument('--long-form',action='store_true')
    args=parser.parse_args()
    extract(args.folder,args.dest,args.extended or args.long_form,args.long_form)
