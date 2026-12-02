# Iqra_TTS (IqraEval, CC-BY-NC-4.0) -> a test set for the app's lahn check:
# each sentence located in the Uthmani text (surah, ayah, word range), and
# which of its words were said wrong (sentence_aug differs from sentence_ref).
import sys, json, re, io, wave, random, collections
import pyarrow.parquet as pq
import numpy as np
src, quran, out, N = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
Q = json.load(open(quran))['data']['surahs']
DIA = re.compile('[ً-ٰٟۖ-ۭـ]')
def skel(w):
    w = DIA.sub('', w).replace('ٱ', 'ا')
    for a, b in (('أ', ''), ('إ', ''), ('آ', ''), ('ء', ''), ('ؤ', 'و'), ('ئ', 'ي'), ('ى', 'ي'), ('ة', 'ه'), ('ا', '')):
        w = w.replace(a, b)
    return w
index = collections.defaultdict(list)
ayahs = []
for s in Q:
    for a in s['ayahs']:
        ws = [w for w in a['text'].split() if re.search('[ء-يٱ]', w)]
        # the first ayah of a surah carries the basmala in this text
        if a['numberInSurah'] == 1 and s['number'] not in (1, 9) and len(ws) > 4: ws = ws[4:]
        sk = [skel(w) for w in ws]
        ayahs.append((s['number'], a['numberInSurah'], sk))
        for i, x in enumerate(sk): index[x].append((len(ayahs) - 1, i))
def locate(words):
    sk = [skel(w) for w in words]
    best = None
    for ai, i in index.get(sk[0], []) + index.get(sk[1], []):
        s, a, ak = ayahs[ai]
        for start in (i, i - 1):
            if start < 0 or start + len(sk) > len(ak): continue
            hits = sum(1 for k in range(len(sk)) if ak[start + k] == sk[k])
            if hits >= len(sk) - 1 and (best is None or hits > best[0]): best = (hits, s, a, start)
    return best
t = pq.read_table(src)
rows = list(range(t.num_rows)); random.seed(3); random.shuffle(rows)
kept = []
for r in rows:
    if len(kept) >= N: break
    ref = t.column('sentence_ref')[r].as_py().split(); aug = t.column('sentence_aug')[r].as_py().split()
    if len(ref) != len(aug) or len(ref) < 4: continue
    loc = locate(ref)
    if not loc: continue
    _, s, a, start = loc
    norm = lambda w: w.replace('ـ', '')
    err = [k for k in range(len(ref)) if norm(ref[k]) != norm(aug[k]) and not (k == len(ref) - 1 and DIA.sub('', ref[k][:-1]) == DIA.sub('', aug[k]) and ref[k].rstrip('ًٌٍَُِْ') == aug[k].rstrip('ًٌٍَُِْ'))]
    audio = t.column('audio')[r].as_py()
    raw = audio['bytes']
    name = f'tts-{r}.wav'
    with open(f'{out}/{name}', 'wb') as f: f.write(raw)
    kept.append({'file': name, 'surah': s, 'ayah': a, 'from': start, 'to': start + len(ref), 'err': err, 'ref': ref, 'aug': aug,
                 'speaker': t.column('speaker')[r].as_py(), 'phoneme_ref': t.column('phoneme_ref')[r].as_py(), 'phoneme_mis': t.column('phoneme_mis')[r].as_py()})
json.dump(kept, open(f'{out}/index.json', 'w'), ensure_ascii=False, indent=0)
print(len(kept), 'kept;', sum(len(k['err']) for k in kept), 'wrong words of', sum(k['to'] - k['from'] for k in kept))
print(collections.Counter(k['speaker'] for k in kept))
