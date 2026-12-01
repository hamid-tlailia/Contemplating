// السيناريوهات المشتركة لنافذة «اختبار التسميع»: كلّ واحدٍ آيةٌ وما يُرسله المحرّك.
const { SURAH } = require("./lib.js");
const spoken = (w) => w.replace(/[ً-ٰٟۖ-ۭ]/g, "").replace(/ٱ/g, "ا").replace(/ـ/g, "");
const ayah = (s, n) => SURAH(s).ayahs[n - 1].text;
const words = (s, n) => ayah(s, n).split(/\s+/).filter((w) => /[ء-يٱ]/.test(w)).map(spoken);
// An interim that grows word by word, then the final.
const breath = (ws) => [...ws.map((_, k) => ["i", ws.slice(0, k + 1).join(" ")]), ["f", ws.join(" ")]];
const W = words(2, 2);   // ذلك الكتاب لا ريب فيه هدى للمتقين
const W3 = words(2, 3);
const L = words(2, 255);
module.exports = {
  spoken, ayah, words, breath,
  CASES: [
    { id: 1, name: "تلاوةٌ تامّة", text: ayah(2, 2), steps: breath(W) },
    { id: 2, name: "كلمةٌ ناقصة", text: ayah(2, 2), steps: breath(W.filter((_, k) => k !== 3)) },
    { id: 3, name: "كلمةٌ مُبدَلة", text: ayah(2, 2), steps: breath(W.map((w, k) => (k === 3 ? "الناس" : w))) },
    { id: 4, name: "كلمةٌ زائدة", text: ayah(2, 2), steps: breath([...W.slice(0, 3), "يعني", ...W.slice(3)]) },
    { id: 5, name: "كلماتٌ مكرّرة", text: ayah(2, 2), steps: breath([...W.slice(0, 2), ...W.slice(0, 2), ...W.slice(2)]) },
    { id: 6, name: "ترتيبٌ خاطئ", text: ayah(2, 2), steps: breath([...W.slice(2, 5), ...W.slice(0, 2), ...W.slice(5)]) },
    { id: 7, name: "وقفاتٌ طويلة", text: ayah(2, 255), steps: [...breath(L.slice(0, 8)), ["end"], ["wait", 400], ...breath(L.slice(8, 20)), ["end"], ["wait", 400], ...breath(L.slice(20))] },
    { id: 8, name: "المحرّك يعيد مقطعا سابقا", text: ayah(2, 2), steps: [...breath(W.slice(0, 4)), ["end"], ["f", W.slice(0, 4).join(" ")], ...breath(W.slice(4))] },
    { id: 9, name: "مؤقّتٌ يتبدّل قبل أن يُختم", text: ayah(2, 2), steps: [["i", "ذلك"], ["i", "ذلك الكتاب لا رين"], ["i", "ذلك الكتاب لا ريب في"], ["i", "ذلك الكتاب"], ["f", W.slice(0, 5).join(" ")], ...breath(W.slice(5))] },
    { id: 14, name: "اختلاف الرسم (الصلوة، ذلك، الكتاب)", text: ayah(2, 3), steps: breath(W3.map((w) => w.replace("الصلوة", "الصلاة"))) },
    { id: 15, name: "الآية الطويلة كاملة", text: ayah(2, 255), steps: [...breath(L.slice(0, 15)), ["end"], ...breath(L.slice(15, 35)), ["end"], ...breath(L.slice(35))] },
  ],
};
