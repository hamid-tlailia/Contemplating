"""The phonetic reference the harakat check reads: every ayah of the Quran as a
correct Hafs recitation of it sounds (the Quran phonetic script of
quran-transcript, the one the tajweed model writes), and where in that script
each of the app's words is.

    pip install quran-transcript
    python tools/phonetic/build.py tests/.data/quran.json appwords.json data/phonetic

quran.json: the whole Quran as the app loads it (api.alquran.cloud quran-uthmani,
which tests/lib.js saves). appwords.json: the app's own words for every ayah
(quranWords(text), [surah][ayah] -> [word]), dumped from the app in a browser.
Out: data/phonetic/NNN.json, one per surah:

    {"v": 1, "a": {"<ayah>": ["<script>", [s0, e0, s1, e1, ...]]}}

one [s, e) per app word - the span of the script it is heard in, -1 -1 for a
word that is not heard on its own (a basmala at the head of ayah 1 here has none:
the reciter may or may not say it). An ayah whose words do not line up with
quran-transcript's, letter for letter, is left out: the check skips it.
"""
import json, os, re, sys
from quran_transcript import Aya, quran_phonetizer, MoshafAttributes

MOSHAF = MoshafAttributes(rewaya='hafs', madd_monfasel_len=4, madd_mottasel_len=4, madd_mottasel_waqf=4, madd_aared_len=4)
FOLD = {'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ٲ': 'ا', 'ى': 'ي', 'ئ': 'ي', 'ی': 'ي', 'ے': 'ي', 'ؤ': 'و', 'ة': 'ه', 'ک': 'ك'}
LETTERS = set('ءابتثجحخدذرزسشصضطظعغفقكلمنهوي')


def skeleton(w):
    # the hamza is spelled on a seat, alone or over a tatweel (ٱلْءَاخِرَةِ, ٱلْـَٔاخِرَةِ): the words are the same
    return ''.join(f for f in (FOLD.get(c, c) for c in w) if f in LETTERS and f != 'ء')


def spans_of(words):
    """the script of `words` and each word's [s, e) in it (imam.expected's rule: the union of its letters' spans)"""
    o = quran_phonetizer(' '.join(words), MOSHAF, remove_spaces=True)
    ph, mp, out, pos = o.phonemes, o.mappings, [], 0
    for w in words:
        ps = [m.pos for m in mp[pos:pos + len(w)] if m.pos[1] > m.pos[0]]
        out.append((min(p[0] for p in ps), max(p[1] for p in ps)) if ps else (-1, -1))
        pos += len(w) + 1
    return ph, out


def main(quran_json, appwords_json, out_dir):
    app = json.load(open(appwords_json))
    os.makedirs(out_dir, exist_ok=True)
    left_out = []
    for si, surah in enumerate(app, 1):
        res = {}
        for ai, words in enumerate(surah, 1):
            qt = Aya(si, ai).get().uthmani.split(' ')
            lead = 0
            # alquran.cloud writes the basmala at the head of every first ayah but al-Fatiha's and at-Tawba's
            if ai == 1 and si not in (1, 9) and len(words) == len(qt) + 4:
                lead = 4
            body = words[lead:]
            if len(body) != len(qt) or any(skeleton(a) != skeleton(b) for a, b in zip(body, qt)):
                left_out.append(f'{si}:{ai}'); continue
            ph, sp = spans_of(qt)
            flat = [-1, -1] * lead + [x for s in sp for x in s]
            res[str(ai)] = [ph, flat]
        with open(os.path.join(out_dir, f'{si:03d}.json'), 'w', encoding='utf-8') as f:
            json.dump({'v': 1, 'a': res}, f, ensure_ascii=False, separators=(',', ':'))
        print(si, len(res), flush=True)
    print('left out', len(left_out), ' '.join(left_out[:60]))


if __name__ == '__main__':
    main(*sys.argv[1:4])
