# المرجع الصوتيّ لتنبيه الحركات

`data/phonetic/NNN.json` — كلّ آيةٍ كما تُنطق في تلاوةٍ صحيحة برواية حفص، بالرسم
الصوتيّ الذي يكتبه نموذج الحركات (quran-transcript)، ومع كلّ كلمةٍ من كلمات
التطبيق موضعُها فيه. يُبنى مرّةً واحدة:

```sh
pip install quran-transcript
# كلمات التطبيق لكلّ آية: quranWords(text) من التطبيق نفسه، في متصفّح
python tools/phonetic/build.py tests/.data/quran.json appwords.json data/phonetic
```

تُترك الآية التي لا تتطابق كلماتها حرفًا بحرف مع كلمات quran-transcript (8 من 6236)،
فلا يُفحص فيها شيء.
