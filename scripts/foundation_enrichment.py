"""Conservative inflections and original aligned examples for foundation-v1."""
import json
import re
import zipfile
from collections import defaultdict

# Exclude common stress, stem, voicing and lexical exceptions.
EXCLUDE = set("""use close house excuse refuse present object record produce permit project
lead read wind live tear desert content subject contract increase decrease progress address
conduct export import conflict suspect protest insult extract reject rebel separate graduate
estimate associate alternate advocate attribute compound document minute bow bass wound
mouth bath path truth youth cloth wreath knife leaf shelf life wife wolf half calf thief
loaf self foot tooth man woman child mouse goose ox person fish sheep deer series species
say do have be go lie die tie age learn bless naked want cost put cut hurt hit set let
run come see fall get sit stand write speak take give make find keep hold leave buy
bring teach catch think know eat drink sleep feel meet pay send tell build lose win
sell hear choose wear break drive fly grow draw show throw begin swim forget become
ring hide ride rise beat understand spend lend deal feed fight sing shake hang blow""".split())
POS = re.compile(r'(?:^|；)\s*([a-z]+)\.\s*(.+?)(?=；\s*[a-z]+\.|$)')
TOKEN = re.compile(r"[a-z]+(?:['-][a-z]+)*")

def candidates(core):
    forms = defaultdict(list)
    for root, row in core.items():
        if not re.fullmatch('[a-z]{3,}',root) or root in EXCLUDE or row['word'] != root:
            continue
        senses = {}
        for pos, gloss in POS.findall(row.get('definition_zh','')):
            if pos in ('n','vt','vi','v') and re.search('[一-龥]', gloss):
                senses.setdefault(pos[0],gloss)
        y = re.search('[^aeiou]y$',root)
        plural = root[:-1]+'ies' if y else root+('es' if root.endswith(('s','sh','ch','x','z')) else 's')
        for pos, gloss in senses.items():
            forms[plural].append((root,pos,gloss,'s'))
            if pos != 'v':
                continue
            past = root[:-1]+'ied' if y else root+('d' if root.endswith('e') else 'ed')
            stem = root[:-1] if root.endswith('e') and not root.endswith(('ee','ye','oe')) else root
            forms[past].append((root,pos,gloss,'ed'))
            forms[stem+'ing'].append((root,pos,gloss,'ing'))
            if re.search('[aeiou][bdgklmnprst]$',root):
                for suffix in ('ed','ing'):
                    forms[root+root[-1]+suffix].append((root,pos,gloss,suffix))
    return forms

def pronounce(ipa, suffix):
    if ipa and ipa.endswith('(r)'):
        ipa = ipa[:-3] + ('r' if suffix == 'ing' else '')
    if not ipa or re.search(r'[(); /,]',ipa) or ipa.endswith(('θ','̩')):
        return None
    last = ipa[-1]
    if suffix=='s':
        ending = 'ɪz' if last in 'szʃʒ' else 's' if last in 'ptkf' else 'z'
    elif suffix=='ed':
        ending = 'ɪd' if last in 'td' else 't' if last in 'pkfsʃ' else 'd'
    else:
        ending = 'ɪŋ'
    return ipa + ending

def inflect(word, row, forms, core):
    if row.get('definition_zh') or row['word']!=word or word not in forms:
        return
    intro = row.get('definition_en','')[:185].lower().split('{')[0]
    labels = {'s':'第三人称单数','ing':'现在分词或动名词','ed':'过去式或过去分词'}
    matches = []
    for root,pos,gloss,suffix in forms[word]:
        kind = 'plural' if pos=='n' else {'s':'third[- ]person','ed':'past','ing':'present participle|gerund|[- ]ing form'}[suffix]
        if re.search(r'\b(?:'+kind+r')\b[^.,:;]{0,55}?\bof (?:the (?:verb|noun) )?'+root+r'\b',intro):
            matches.append((root,pos,gloss,suffix))
    if len(matches)!=1:
        return
    root,pos,gloss,suffix = matches[0]
    label = '复数' if pos=='n' else labels[suffix]
    row['definition_zh'] = f'{pos}. {gloss}（{root} 的{label}）'
    row.setdefault('pos',pos+'.')
    row['derived_from'] = root
    ipa = pronounce(core[root].get('ipa'),suffix)
    if ipa and not row.get('ipa'):
        row['ipa'] = ipa
        row['ipa_source'] = '规则推导'

def original_examples(src, un):
    result = {}
    def add(en,zh,credit):
        if not (3<=len(en.split())<=20 and len(en)<=145 and len(zh)<=110 and re.search('[一-龥]',zh)):
            return
        for word in TOKEN.findall(en.lower().replace('’',"'")):
            if len(word)>1 and word not in result:
                result[word] = dict(en=en,zh=zh,source=credit)
    cmn = src/'UN CORPUS/cmn-eng.zip'
    if cmn.exists():
        with zipfile.ZipFile(cmn) as z, z.open('cmn.txt') as lines:
            for line in lines:
                en,zh,credit = line.decode('utf8').rstrip().split('\t')
                if 'tatoeba.org' in credit:
                    add(en,zh,credit)
    if un:
        with un.open(encoding='utf8') as lines:
            for line in lines:
                en,zh,i = json.loads(line)
                add(en,zh,f'UN Corpus v1.0 (United Nations) · en-zh #{i}')
    return result
