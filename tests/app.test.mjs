// app.js: vakit hesapları, tarih/saat yardımcıları, ekrana yazma ve veri alma akışı.
// Beklenen değerler elle hesaplanmıştır; kodun kendi çıktısından türetilmemiştir.
import test from "node:test";
import assert from "node:assert/strict";
import { yukle, yanit, metin } from "./yardimci.mjs";

// Diyanet (Worker) biçiminde dört gün; saatler Türkiye saatidir.
const SATIRLAR = [
  ["02.12.2026", "06:20", "07:50", "12:00", "14:10", "17:00", "18:30"],
  ["03.12.2026", "06:21", "07:51", "12:01", "14:11", "16:59", "18:29"],
  ["04.12.2026", "06:22", "07:52", "12:01", "14:11", "16:59", "18:29"],
  ["05.12.2026", "06:23", "07:53", "12:02", "14:12", "16:58", "18:28"]
].map(([t, i, g, o, ik, a, y]) => ({
  MiladiTarihKisaIso8601: t, HicriTarihUzun: "22 Cemaziyelahir 1448",
  Imsak: i, Gunes: g, Ogle: o, Ikindi: ik, Aksam: a, Yatsi: y
}));

// Türkiye saati (UTC+3) -> test saati. Örn: yerel("03.12", "10:00") = 03.12.2026 10:00 İstanbul
const yerel = (gunAy, ss) => {
  const [g, a] = gunAy.split(".").map(Number);
  const [h, m, s = 0] = ss.split(":").map(Number);
  return new Date(Date.UTC(2026, a - 1, g, h - 3, m, s)).toISOString();
};

function hazir(iso, { satirlar = SATIRLAR } = {}) {
  const app = yukle("app.js", { baslangic: iso });
  app.js(`state.times = mapDays(${JSON.stringify(satirlar)})`);
  return app;
}
const goster = (app) => {
  app.js("cachedNextEvent = null; lastRenderedImsakDate = null; lastScanAt = 0; sunriseAt = 0; tickCountdown()");
  return Object.fromEntries(
    ["teheccudTime", "arasiTime", "seherTime", "sabahTime", "camideTime", "imsakMiniTime", "gunesMiniTime", "nextName", "nextTime", "nextRaw", "nextRemain"]
      .map((id) => [id, app.ogeAl(id).textContent])
  );
};

// ---------- gece hesapları ----------
test("Teheccüd, seher ve aradaki vakit: gün içinde (akşam 16:59 → ertesi imsak 06:22)", () => {
  const g = goster(hazir(yerel("03.12", "10:00")));
  // gece 13s23dk: seher = imsak − 1/6 = 04:08:10 → 04:09 ; teheccüd = imsak − 1/3 = 01:54:20 → 01:55 ; ara = 03:01:15 → 03:02
  assert.equal(g.seherTime, "04:09");
  assert.equal(g.teheccudTime, "01:55");
  assert.equal(g.arasiTime, "03:02");
  assert.equal(g.imsakMiniTime, "06:22");
  assert.equal(g.gunesMiniTime, "07:52");
});

test("Dakikaya yuvarlama her zaman yukarı: tam dakikaya denk gelen değer artmaz", () => {
  const g = goster(hazir(yerel("04.12", "08:00")));
  // 04.12 08:00 → akşam 04.12 16:59, imsak 05.12 06:23 (gece 13s24dk): seher tam 04:09:00, teheccüd tam 01:55:00, ara tam 03:02:00
  assert.equal(g.seherTime, "04:09");
  assert.equal(g.teheccudTime, "01:55");
  assert.equal(g.arasiTime, "03:02");
});

test("Gece yarısı geçince hesap değişmez (aynı gece, aynı sonuç)", () => {
  const once = goster(hazir(yerel("03.12", "23:00")));
  const sonra = goster(hazir(yerel("04.12", "00:30")));
  for (const k of ["teheccudTime", "arasiTime", "seherTime", "sabahTime", "camideTime"]) assert.equal(sonra[k], once[k], k);
  assert.equal(sonra.teheccudTime, "01:55");
});

test("Gün doğumundan önce önceki akşam kullanılır, doğunca bir sonraki geceye geçilir (sınır: 07:51:00)", () => {
  const donem = (iso) => hazir(iso).json("findActivePeriod(state.times).imsakDay.date");
  assert.equal(donem(yerel("03.12", "07:50:59")), "2026-12-03T00:00:00.000Z");
  assert.equal(donem(yerel("03.12", "07:51:00")), "2026-12-04T00:00:00.000Z");
  // gün doğmadan: akşam 02.12 17:00 → imsak 03.12 06:21 (13s21dk): seher 04:07:30 → 04:08, teheccüd 01:54:00 → 01:54
  const g = goster(hazir(yerel("03.12", "07:50:59")));
  assert.equal(g.seherTime, "04:08");
  assert.equal(g.teheccudTime, "01:54");
});

test("Liste sınırları: ilk gün gün doğmadan veri yok; son gün gün doğduktan sonra bugünün kaydı kullanılır", () => {
  assert.equal(hazir(yerel("02.12", "05:00")).js("findActivePeriod(state.times)"), null);
  const son = hazir(yerel("05.12", "12:00"));
  assert.equal(son.json("findActivePeriod(state.times).aksamDay.date"), "2026-12-04T00:00:00.000Z");
  assert.equal(son.json("findActivePeriod(state.times).imsakDay.date"), "2026-12-05T00:00:00.000Z");
});

// ---------- sabah ve camide ----------
// Fixture (03.12 10:00 → bir sonraki gece): imsak 06:22, güneş 07:52 → camide: güneş modunda 07:22, imsak modunda 06:52.
// Uyanma saati = camide vakti − dakika. Güneş modunda imsak sınırdır (en çok 60 dk); imsak modunda sınır 120 dk'dır.
const sabahSaati = (mod, deger) => {
  const a = hazir(yerel("03.12", "10:00"));
  a.js(`setCamideMode(${JSON.stringify(mod)})`);
  a.js(`dkInput.value = ${JSON.stringify(deger)}`);
  return goster(a).sabahTime;
};

test("Güneşten 30 dk önce seçiliyken: uyanma saati camide vaktinden (07:22) geriye sayılır; imsaktan öne geçemez", () => {
  assert.equal(sabahSaati("gunes", ""), "06:22");   // süre yok → imsak
  assert.equal(sabahSaati("gunes", "1"), "07:21");
  assert.equal(sabahSaati("gunes", "45"), "06:37");
  assert.equal(sabahSaati("gunes", "60"), "06:22"); // tam sınır = imsak
  assert.equal(sabahSaati("gunes", "200"), "06:22"); // sınırı aşınca imsak
  assert.equal(sabahSaati("gunes", "0"), "06:22");
  assert.equal(sabahSaati("gunes", "abc"), "06:22");
});

test("İmsaktan 30 dk sonra seçiliyken: uyanma saati camide vaktinden (06:52) geriye sayılır; 120 dk'ya kadar imsaktan önceye de inebilir", () => {
  assert.equal(sabahSaati("imsak", ""), "06:22");    // süre yok → imsak
  assert.equal(sabahSaati("imsak", "1"), "06:51");
  assert.equal(sabahSaati("imsak", "30"), "06:22");  // camide − 30 dk = imsak
  assert.equal(sabahSaati("imsak", "57"), "05:55");
  assert.equal(sabahSaati("imsak", "120"), "04:52"); // sınırın kendisi geçerli
  assert.equal(sabahSaati("imsak", "0"), "06:22");
  assert.equal(sabahSaati("imsak", "abc"), "06:22");
});

test("İmsak modunda 120 dk aşılırsa saat 120. dakikada (camide − 120 dk) sabit kalır ve kutuya 120 yazılır", () => {
  for (const v of ["121", "200", "999"]) assert.equal(sabahSaati("imsak", v), "04:52", v); // 06:52 − 120 dk
  const a = hazir(yerel("03.12", "10:00"));
  a.js('setCamideMode("imsak")');
  goster(a);
  a.js('dkInput.value = "121"');
  assert.equal(a.js("getSabahOffset()"), 120); // kutu henüz düzeltilmeden bile hesap 120'de kalır
  assert.equal(a.js("clampOffsetInput(dkInput)"), true);
  assert.equal(Number(a.ogeAl("dkInput").value), 120);
  assert.equal(a.js("getSabahOffset()"), 120);
  a.js('dkInput.value = "500"; onOffsetChange()'); // yazarken de aynı: kutu 120'ye döner, saat sabit, kayıt güncellenir
  assert.equal(Number(a.ogeAl("dkInput").value), 120);
  assert.equal(a.ogeAl("sabahTime").textContent, "04:52");
  assert.equal(a.depo.getItem("kiyamul-leyl.sabahOffset.imsak.v2"), "120");
});

test("Camide farz vakti: güneşten 30 dk önce ya da imsaktan 30 dk sonra", () => {
  const a = hazir(yerel("03.12", "10:00"));
  assert.equal(goster(a).camideTime, "07:22");
  a.js('setCamideMode("imsak")');
  assert.equal(goster(a).camideTime, "06:52");
});

test("Süre kutusu sınırı: güneş modunda camide vakti–imsak farkı (60 dk), imsak modunda 120 dk", () => {
  const a = hazir(yerel("03.12", "10:00"));
  goster(a);
  assert.equal(a.ogeAl("dkInput").max, "60");
  a.js('dkInput.value = "200"');
  assert.equal(a.js("clampOffsetInput(dkInput)"), true);
  assert.equal(Number(a.ogeAl("dkInput").value), 60);
  assert.equal(a.js("getSabahOffset()"), 60);
  a.js('setCamideMode("imsak", true)');
  assert.equal(a.ogeAl("dkInput").max, "120");
  assert.match(a.ogeAl("dkInput").title, /En fazla 120 dk/);
});

test("Her camide seçeneğinin süresi ayrı saklanır; seçenek değişince kendi değeri gelir", () => {
  const a = hazir(yerel("03.12", "10:00"));
  const kutu = () => a.ogeAl("dkInput").value;
  a.js('dkInput.value = "27"; onOffsetChange()');
  assert.equal(a.depo.getItem("kiyamul-leyl.sabahOffset.gunes.v2"), "27");
  a.js('setCamideMode("imsak", true)');
  assert.equal(kutu(), "");                          // imsak seçeneğinin değeri henüz yok
  a.js('dkInput.value = "57"; onOffsetChange()');
  assert.equal(a.depo.getItem("kiyamul-leyl.sabahOffset.imsak.v2"), "57");
  assert.equal(a.ogeAl("sabahTime").textContent, "05:55");
  a.js('setCamideMode("gunes", true)');
  assert.equal(kutu(), "27");                        // güneş değeri korunmuş
  assert.equal(a.ogeAl("sabahTime").textContent, "06:55"); // 07:22 − 27
  a.js('setCamideMode("imsak", true)');
  assert.equal(kutu(), "57");
});

test("Açılışta kayıtlı seçenek ve onun süresi yüklenir", () => {
  const imsak = yukle("app.js", { onDepo: { "kiyamul-leyl.camideMode.v1": "imsak", "kiyamul-leyl.sabahOffset.imsak.v2": "40", "kiyamul-leyl.sabahOffset.gunes.v2": "10" } });
  assert.equal(imsak.ogeAl("dkInput").value, "40");
  const gunes = yukle("app.js", { onDepo: { "kiyamul-leyl.sabahOffset.imsak.v2": "40", "kiyamul-leyl.sabahOffset.gunes.v2": "10" } });
  assert.equal(gunes.ogeAl("dkInput").value, "10");
});

test("Eski sürümün kayıtlı süresi (güneşe göre) 30 dk düşülerek taşınır: uyanma saati aynı kalır", () => {
  const eski = yukle("app.js", { onDepo: { "kiyamul-leyl.sabahOffset.v1": "57" } });
  assert.equal(eski.depo.getItem("kiyamul-leyl.sabahOffset.gunes.v2"), "27");
  assert.equal(eski.depo.getItem("kiyamul-leyl.sabahOffset.v1"), null); // eski kayıt silinir
  assert.equal(eski.ogeAl("dkInput").value, "27");
  const kucuk = yukle("app.js", { onDepo: { "kiyamul-leyl.sabahOffset.v1": "20" } });
  assert.equal(kucuk.depo.getItem("kiyamul-leyl.sabahOffset.gunes.v2"), "1"); // camide vaktinden sonrası temsil edilemez → en az 1
  const var_ = yukle("app.js", { onDepo: { "kiyamul-leyl.sabahOffset.v1": "57", "kiyamul-leyl.sabahOffset.gunes.v2": "33" } });
  assert.equal(var_.depo.getItem("kiyamul-leyl.sabahOffset.gunes.v2"), "33"); // yeni kayıt varsa üzerine yazılmaz
  const bozuk = yukle("app.js", { onDepo: { "kiyamul-leyl.sabahOffset.v1": "abc" } });
  assert.equal(bozuk.depo.getItem("kiyamul-leyl.sabahOffset.gunes.v2"), null);
  assert.equal(bozuk.depo.getItem("kiyamul-leyl.sabahOffset.v1"), null);
});

// ---------- duha ve kerahat ----------
test("Duha ve kerahat kartları (03.12 saat 10:00)", () => {
  const a = hazir(yerel("03.12", "10:00"));
  goster(a);
  const kart = (id) => a.ogeAl(id);
  // duha = imsak 06:21 + (akşam 16:59 − imsak)/4 = 09:00:30 → 09:01 ; bitiş = öğle 12:01 − 20 dk = 11:41
  assert.equal(kart("dkDuha").querySelector(".dk-rng").textContent, "09:01 – 11:41");
  assert.equal(kart("dkDuha").querySelector(".dk-cd").hidden, false);
  assert.equal(kart("dkDuha").querySelector(".dk-cd").querySelector("b").textContent, "01:41:00");
  assert.equal(kart("dkSabah").querySelector(".dk-rng").textContent, "08:43");   // güneş 07:51 + 52 dk
  assert.equal(kart("dkOgle").querySelector(".dk-rng").textContent, "11:41");    // öğle − 20 dk
  assert.equal(kart("dkIkindi").querySelector(".dk-rng").textContent, "16:07");  // akşam − 52 dk
  // kerahat yok → kırmızı değil; duha içinde → yeşil (kırmızı değil)
  for (const id of ["dkDuha", "dkSabah", "dkOgle", "dkIkindi"]) assert.equal(kart(id).classList.contains("red"), false, id);
});

test("Kerahat vakti sürerken kart kırmızı olur ve ⛔ görünür (öğle kerahati 11:45)", () => {
  const a = hazir(yerel("03.12", "11:45"));
  goster(a);
  assert.equal(a.ogeAl("dkOgle").classList.contains("red"), true);
  assert.equal(a.ogeAl("dkOgle").querySelector(".dk-no").hidden, false);
  // duha bitti → sarı (duha dışında kırmızı sınıfı açık)
  assert.equal(a.ogeAl("dkDuha").classList.contains("red"), true);
  assert.equal(a.ogeAl("dkDuha").querySelector(".dk-cd").hidden, true);
});

test("Akşam ezanından sonra kartlar yarının vaktini gösterir", () => {
  const a = hazir(yerel("03.12", "17:30"));
  goster(a);
  // yarın (04.12): imsak 06:22, akşam 16:59 → duha 06:22 + 10s37dk/4 = 09:01:15 → 09:02 ; bitiş öğle 12:01 − 20 = 11:41
  assert.equal(a.ogeAl("dkDuha").querySelector(".dk-rng").textContent, "09:02 – 11:41");
  assert.equal(a.ogeAl("dkSabah").querySelector(".dk-rng").textContent, "08:44"); // 04.12 güneş 07:52 + 52
});

// ---------- üstteki yeşil çubuk ----------
test("Sıradaki vakit: öğle (temkin 5 dk) → '/' ile temkinsiz saat gösterilir", () => {
  const g = goster(hazir(yerel("03.12", "10:00")));
  assert.deepEqual([g.nextName, g.nextTime, g.nextRaw, g.nextRemain], ["Öğle Vakti", "12:01", "/11:56", "02:01:00"]);
});

test("Sıradaki vakit: ikindi 4 dk, akşam 7 dk temkin", () => {
  const ik = goster(hazir(yerel("03.12", "13:00")));
  assert.deepEqual([ik.nextName, ik.nextTime, ik.nextRaw], ["İkindi Vakti", "14:11", "/14:07"]);
  const ak = goster(hazir(yerel("03.12", "16:00")));
  assert.deepEqual([ak.nextName, ak.nextTime, ak.nextRaw, ak.nextRemain], ["Akşam Vakti", "16:59", "/16:52", "00:59:00"]);
});

test("Yatsı ve sabah (imsak) için slash yoktur", () => {
  const y = goster(hazir(yerel("03.12", "17:30")));
  assert.deepEqual([y.nextName, y.nextTime, y.nextRaw, y.nextRemain], ["Yatsı Vakti", "18:29", "", "00:59:00"]);
  const s = goster(hazir(yerel("03.12", "19:00")));
  assert.deepEqual([s.nextName, s.nextTime, s.nextRaw, s.nextRemain], ["Sabah Vakti", "06:22", "", "11:22:00"]);
});

test("AlAdhan kaynağında temkin gösterilmez", () => {
  const a = hazir(yerel("03.12", "10:00"));
  a.js('source = "aladhan"');
  assert.equal(goster(a).nextRaw, "");
});

// ---------- yardımcı fonksiyonlar ----------
test("hm: saat metnini düzenler, geçersizi '--:--' yapar", () => {
  const a = yukle("app.js");
  const hm = (v) => a.json(`hm(${JSON.stringify(v)})`);
  assert.equal(hm("5:07"), "05:07");
  assert.equal(hm("05:07:33"), "05:07");
  assert.equal(hm("05:07 (+03)"), "05:07");
  assert.equal(hm("24:00"), "--:--");
  assert.equal(hm("12:60"), "--:--");
  assert.equal(hm(null), "--:--");
  assert.equal(hm(""), "--:--");
});

test("parseDay: gerçek tarihleri kabul eder, olmayanları reddeder", () => {
  const a = yukle("app.js");
  const p = (v) => a.json(`parseDay(${JSON.stringify(v)})`);
  assert.equal(p("29.02.2028"), "2028-02-29T00:00:00.000Z");
  assert.equal(p("29.02.2027"), null);
  assert.equal(p("31.04.2026"), null);
  assert.equal(p("2026-12-03T00:00:00"), "2026-12-03T00:00:00.000Z");
  assert.equal(p("01.01.1999"), null);
  assert.equal(p("bozuk"), null);
});

test("parseTime: Türkiye saatini UTC'ye çevirir (UTC+3)", () => {
  const a = yukle("app.js");
  assert.equal(a.json('parseTime("05:00", new Date(Date.UTC(2026, 11, 3)))'), "2026-12-03T02:00:00.000Z");
  assert.equal(a.json('parseTime("00:30", new Date(Date.UTC(2026, 11, 3)))'), "2026-12-02T21:30:00.000Z");
  assert.equal(a.json('parseTime("--:--", new Date())'), null);
  assert.equal(a.json('parseTime("5:0", new Date())'), null);
});

test("fmt: saniye varsa dakikayı yukarı yuvarlar, Türkiye saatinde yazar", () => {
  const a = yukle("app.js");
  assert.equal(a.json("fmt(new Date(Date.UTC(2026, 11, 3, 1, 54, 20)))"), "04:55");
  assert.equal(a.json("fmt(new Date(Date.UTC(2026, 11, 3, 1, 54, 0)))"), "04:54");
  assert.equal(a.json("fmt(new Date(Date.UTC(2026, 11, 3, 20, 59, 1)))"), "00:00"); // gece yarısını aşar
  assert.equal(a.json("fmt(null)"), "--:--");
});

test("formatRemain ve formatDate", () => {
  const a = yukle("app.js");
  assert.equal(a.json("formatRemain(0)"), "00:00:00");
  assert.equal(a.json("formatRemain(3661000)"), "01:01:01");
  assert.equal(a.json("formatRemain(-5000)"), "00:00:00");
  assert.equal(a.json("formatRemain(100 * 3600000)"), "100:00:00");
  assert.equal(a.json("formatDate(new Date(Date.UTC(2026, 11, 3)))"), "3 Aralık 2026, Perşembe");
});

test("İl adı yardımcıları: büyük/küçük harf ve Türkçe karakterler", () => {
  const a = yukle("app.js");
  assert.equal(a.json('toTitle("İSTANBUL")'), "İstanbul");
  assert.equal(a.json('toTitle("IĞDIR")'), "Iğdır");
  assert.equal(a.json('toTitle("AFYONKARAHİSAR")'), "Afyonkarahisar");
  assert.equal(a.json('toTitle("KAHRAMANMARAŞ")'), "Kahramanmaraş");
  assert.equal(a.json('trToEn("ŞANLIURFA")'), "SANLIURFA");
  assert.equal(a.json('sameIl("İstanbul", "ISTANBUL")'), true);
  assert.equal(a.json('sameIl("Iğdır", "IĞDIR")'), true);
  assert.equal(a.json('sameIl("Ankara", "Adana")'), false);
  assert.equal(a.json('sameIl("", "Adana")'), false);
});

test("İl listesi: 81 il, kod = 500 + sıra", () => {
  const a = yukle("app.js");
  assert.equal(a.json("IL_TR.length"), 81);
  assert.equal(a.json("STATIC_ILLER[39].id"), "539");
  assert.equal(a.json("STATIC_ILLER[39].ad"), "İSTANBUL");
  assert.equal(a.json("STATIC_ILLER[80].id"), "580");
});

// ---------- veri düzenleme ----------
test("mapDays: sıralar, yinelenen günde sonrakini alır, bozuk satırı atar", () => {
  const a = yukle("app.js");
  const satir = (t, imsak) => ({ MiladiTarihKisaIso8601: t, Imsak: imsak, Gunes: "07:00", Ogle: "12:00", Ikindi: "15:00", Aksam: "18:00", Yatsi: "19:30" });
  const gun = a.json(`mapDays(${JSON.stringify([
    satir("05.12.2026", "06:00"), satir("03.12.2026", "05:00"), satir("03.12.2026", "05:05"),
    satir("31.02.2026", "05:00"), satir("01.01.1999", "05:00"), null, 5
  ])})`);
  assert.equal(gun.length, 2);
  assert.deepEqual(gun.map((g) => g.date), ["2026-12-03T00:00:00.000Z", "2026-12-05T00:00:00.000Z"]);
  assert.equal(gun[0].imsak, "05:05");
});

test("mapDays: saatleri düzenler; hepsi geçersiz satır atılır; boş/bozuk yanıt hata verir", () => {
  const a = yukle("app.js");
  const gun = a.json(`mapDays(${JSON.stringify([
    { MiladiTarihKisaIso8601: "03.12.2026", Imsak: "5:07", Gunes: "7:00", Ogle: "12:00", Ikindi: "15:00", Aksam: "18:00", Yatsi: "19:30" },
    { MiladiTarihKisaIso8601: "04.12.2026", Imsak: "x", Gunes: "x", Ogle: "x", Ikindi: "x", Aksam: "x", Yatsi: "x" }
  ])})`);
  assert.equal(gun.length, 1);
  assert.equal(gun[0].imsak, "05:07");
  assert.throws(() => a.js("mapDays([])"), /geçersiz yanıt/);
  assert.throws(() => a.js('mapDays("x")'), /geçersiz yanıt/);
  assert.throws(() => a.js("mapDays(null)"), /geçersiz yanıt/);
});

test("mapDays: imsakiyem biçimi (iç içe 'times', küçük harfli alanlar) da okunur", () => {
  const a = yukle("app.js");
  const gun = a.json(`mapDays(${JSON.stringify([
    { date: "2026-12-03", times: { imsak: "06:21", gunes: "07:51", ogle: "12:01", ikindi: "14:11", aksam: "16:59", yatsi: "18:29" } }
  ])})`);
  assert.equal(gun[0].aksam, "16:59");
  assert.equal(gun[0].date, "2026-12-03T00:00:00.000Z");
});

test("AlAdhan: gün ve Hicrî tarih eşlenir; saat sonundaki '(+03)' atılır", async () => {
  const a = yukle("app.js", { baslangic: yerel("15.12", "12:00") });
  a.fetchAyarla(async () => yanit({
    data: [{
      timings: { Fajr: "06:21 (+03)", Sunrise: "07:51 (+03)", Dhuhr: "12:01 (+03)", Asr: "14:11 (+03)", Maghrib: "16:59 (+03)", Isha: "18:29 (+03)" },
      date: { gregorian: { date: "15-12-2026" }, hijri: { day: "04", month: { number: 6, en: "x" }, year: "1448" } }
    }]
  }));
  const gun = await a.js('getVakitlerAladhan("ISTANBUL")').then((r) => JSON.parse(JSON.stringify(r)));
  assert.equal(gun.length, 1);
  assert.equal(gun[0].imsak, "06:21");
  assert.equal(gun[0].hijri, "4 Cemaziyelahir 1448");
  assert.match(a.istekler[0], /calendarByCity\/2026\/12\?city=Istanbul&country=Turkey&method=13/);
});

// ---------- veri alma akışı (Worker yanıtını taklit ederek) ----------
const proxyHazir = (basliklar = {}, govde = SATIRLAR, durum = 200) => (a) =>
  a.fetchAyarla(async () => yanit(govde, { durum, basliklar }));

function konumluApp(iso = yerel("03.12", "10:00"), kaynak = "diyanet") {
  const a = yukle("app.js", { baslangic: iso });
  a.js(`source = ${JSON.stringify(kaynak)}; state.location = { ilId: "539", ilAd: "İSTANBUL", ilceId: "539", ilceAd: "", ilEn: "ISTANBUL" }`);
  return a;
}
const durumMetni = (a) => a.ogeAl("statusDiv").textContent;
const rozet = (a) => a.ogeAl("dataBadge").textContent;

test("Akış: Worker canlı veri verince vakitler yazılır, rozet 'Canlı veri', konum satırı Merkez", async () => {
  const a = konumluApp();
  proxyHazir({ "X-Source": "live", "X-Cached-At": String(Date.parse(yerel("03.12", "10:00"))), "X-City": "9541 ISTANBUL (exact)" })(a);
  await a.js("loadAndRender()");
  assert.equal(a.ogeAl("teheccudTime").textContent, "01:55");
  assert.match(rozet(a), /^Canlı veri · 10:00 itibarıyla$/);
  assert.equal(durumMetni(a), "");
  assert.equal(metin(a.ogeAl("srcLoc")), "Konum: İstanbul (Merkez · 9541)");
  assert.match(a.istekler[0], /\?stateId=539&il=%C4%B0STANBUL$/); // anlık canlı değil
});

test("Akış: 'Anlık Canlı' kaynakta istek nocache=1 ile gider", async () => {
  const a = konumluApp(yerel("03.12", "10:00"), "diyanetlive");
  proxyHazir({ "X-Source": "live", "X-City": "9541 ISTANBUL (exact)" })(a);
  await a.js("loadAndRender()");
  assert.match(a.istekler[0], /&nocache=1$/);
});

test("Akış: önbellekten gelen veri 'Kayıtlı veri' rozetiyle gösterilir, uyarı çıkmaz", async () => {
  const a = konumluApp();
  proxyHazir({ "X-Source": "cache", "X-Cached-At": String(Date.parse(yerel("03.12", "09:00"))), "X-City": "9541 ISTANBUL (exact)" })(a);
  await a.js("loadAndRender()");
  assert.match(rozet(a), /^Kayıtlı veri · /);
  assert.equal(durumMetni(a), "");
});

test("Akış: Diyanet'ten taze veri alınamayınca (stale) sebep ekranda görünür", async () => {
  const a = konumluApp();
  proxyHazir({ "X-Source": "stale", "X-Cached-At": String(Date.parse(yerel("02.12", "20:00"))), "X-City": "9541 ISTANBUL (exact)", "X-Error": encodeURIComponent("Diyanet zaman aşımı") })(a);
  await a.js("loadAndRender()");
  assert.match(durumMetni(a), /Diyanet'ten taze veri alınamadı: Worker'daki son kayıt gösteriliyor\. \(Diyanet zaman aşımı\)/);
  assert.equal(a.ogeAl("statusDiv").classList.contains("error"), true);
  assert.equal(a.ogeAl("teheccudTime").textContent, "01:55"); // vakitler yine de gösterilir
});

test("Akış: günlük sınır dolunca (limit) bilgi mesajı çıkar", async () => {
  const a = konumluApp();
  proxyHazir({ "X-Source": "limit", "X-Cached-At": String(Date.parse(yerel("03.12", "06:00"))), "X-City": "9541 ISTANBUL (exact)", "X-Error": encodeURIComponent("Günlük sınır doldu") })(a);
  await a.js("loadAndRender()");
  assert.match(durumMetni(a), /^Günlük canlı veri sınırına ulaşıldı: Worker'daki son kayıt gösteriliyor\. \(Günlük sınır doldu\)$/);
});

test("Akış: Worker 502 verirse (ilk açılış) vakitler boş kalır, açıklayıcı mesaj çıkar", async () => {
  const a = konumluApp();
  a.fetchAyarla(async () => yanit({ success: false, message: "Diyanet geçici olarak yanıt vermiyor" }, { durum: 502 }));
  await a.js("loadAndRender()");
  assert.match(durumMetni(a), /^Vakitler alınamadı\. İnternet bağlantınızı kontrol edin;/);
  assert.match(durumMetni(a), /\(Diyanet geçici olarak yanıt vermiyor\)$/);
  assert.equal(a.ogeAl("teheccudTime").textContent, "--:--");
});

test("Akış: veri geldikten sonra bağlantı koparsa ekrandaki vakitler korunur", async () => {
  const a = konumluApp();
  proxyHazir({ "X-Source": "live", "X-City": "9541 ISTANBUL (exact)" })(a);
  await a.js("loadAndRender()");
  a.fetchAyarla(() => Promise.reject(new TypeError("Failed to fetch")));
  await a.js("loadAndRender()");
  assert.match(durumMetni(a), /Ekrandaki vakitler son çekilen verilerdir\./);
  assert.equal(a.ogeAl("teheccudTime").textContent, "01:55");
  assert.match(rozet(a), /^Son veri · /);
});

test("Akış: Worker'dan bugünün kaydı gelmezse hata mesajı verir", async () => {
  const a = konumluApp(yerel("20.12", "10:00"));
  proxyHazir({ "X-Source": "live", "X-City": "9541 ISTANBUL (exact)" })(a);
  await a.js("loadAndRender()");
  assert.match(durumMetni(a), /Bugün için veri bulunamadı\./);
  assert.doesNotMatch(a.ogeAl("teheccudTime").textContent, /\d\d:\d\d/); // hiçbir vakit yazılmaz
});

test("Başlangıç: kayıtlı il hatırlanır ve iller listesi 81 seçenek + 'Şehir seçin' olur", async () => {
  const a = yukle("app.js");
  await new Promise((r) => setImmediate(r));
  assert.equal(a.ogeAl("stateSelect").children.length, 82);
  assert.equal(metin(a.ogeAl("stateSelect").children[0]), "Şehir seçin...");
  assert.match(durumMetni(a), /^İl seçerek başlayın\./);
});
