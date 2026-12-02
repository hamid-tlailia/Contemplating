# Iqra_TTS → tests/.data/iqra

Audio that really holds recitation errors, for `tests/lahn-iqra.test.js`:
[IqraEval/Iqra_TTS](https://huggingface.co/datasets/IqraEval/Iqra_TTS)
(CC-BY-NC-4.0 — measured against, never shipped or committed).

```
curl -L -o tts0.parquet https://huggingface.co/datasets/IqraEval/Iqra_TTS/resolve/main/data/train-00000-of-00013.parquet
pip install pyarrow numpy
python tools/iqra/prep.py tts0.parquet tests/.data/quran.json tests/.data/iqra 240
```

Each sentence is found in the Uthmani text (surah, ayah, word range), and a
word counts as said wrong where `sentence_aug` differs from `sentence_ref`.
