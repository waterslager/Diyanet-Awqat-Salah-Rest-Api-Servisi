// kota.js: kota sayfasının mantığı (kartlar, hata durumları, şifre ve il seçimi). Görünüm (renk, yazı tipi, boşluk) test edilmez.
import test from "node:test";
import assert from "node:assert/strict";
import { yukle, yanit, metin } from "./yardimci.mjs";

const WORKER = "https://diyanet-awqat-salah.ertantan-tr.workers.dev";
const bekle = () => new Promise((r) => setImmediate(r));
const kotaYaniti = (ek = {}) => ({
  success: true,
  il: { id: "539", ad: "İstanbul" }, ilce: { id: "9541", ad: "Merkez" },
  sayac: { kullanilan: 1, limit: 10, kalan: 9, tumIller: 1, toplamLimit: null },
  diyanet: { ok: true, veri: { role: "Admin", daily: [] } }, sonHata: null, ...ek
});
const mesaj = (a) => a.ogeAl("msg").textContent;

test("Türkçe dağıtım eki: birer, ikişer, üçer … onar, yirmişer, yüzer", () => {
  const a = yukle("kota.js");
  const beklenen = { 1: "er", 2: "şer", 3: "er", 4: "er", 5: "er", 6: "şar", 7: "şer", 8: "er", 9: "ar",
    10: "ar", 20: "şer", 30: "ar", 40: "ar", 50: "şer", 60: "ar", 70: "er", 80: "er", 90: "ar", 100: "er" };
  for (const [n, ek] of Object.entries(beklenen)) assert.equal(a.json(`dagitimEki(${n})`), ek, n);
});

test("Yardımcılar: titleCase, fmtTime, asNum", () => {
  const a = yukle("kota.js");
  assert.equal(a.json('titleCase("İSTANBUL")'), "İstanbul");
  assert.equal(a.json('titleCase("IĞDIR")'), "Iğdır");
  assert.equal(a.json(`fmtTime(${Date.parse("2026-12-03T07:00:00Z")})`), "2026-12-03 10:00");
  assert.equal(a.json('asNum("7")'), 7);
  assert.equal(a.json("asNum(0)"), 0);
  for (const bos of ["null", "undefined", '""', '"x"']) assert.equal(a.json(`asNum(${bos})`), null, bos);
});

test("İl listesi 81 il; ilk il seçimi: kayıtlı seçim > ana uygulamanın ili > İstanbul", () => {
  const varsayilan = yukle("kota.js");
  assert.equal(varsayilan.ogeAl("ilSel").children[0].children.length, 81); // seçenekler tek parça halinde eklenir
  assert.equal(varsayilan.ogeAl("ilSel").value, "539");
  assert.equal(yukle("kota.js", { onDepo: { "kiyamul-leyl.ilpref.v1": "ANKARA" } }).ogeAl("ilSel").value, "506");
  assert.equal(yukle("kota.js", { onDepo: { "kiyamul-leyl.ilpref.v1": "ANKARA", "kota.il.v1": "541" } }).ogeAl("ilSel").value, "541");
  assert.equal(yukle("kota.js", { onDepo: { "kota.il.v1": "999" } }).ogeAl("ilSel").value, "539"); // geçersiz kayıt yok sayılır
});

test("Worker sayacı kartı: kalan hak, ilçe ve dağıtım eki", () => {
  const a = yukle("kota.js");
  const kart = (ek) => metin(a.js(`workerCard(${JSON.stringify(kotaYaniti(ek))})`));
  const m = kart({});
  assert.ok(m.includes("İstanbul (Merkez · 9541) · Kalan 9 / 10"), m);
  assert.ok(m.includes("Bugün Diyanet’e Gidilen: 1"), m);
  assert.ok(m.includes("(her il için 10’ar kota hakkı vardır)"), m);
  assert.ok(kart({ ilce: null }).includes("henüz vakit istenmedi"));
  const toplam = kart({ sayac: { kullanilan: 4, limit: 10, kalan: 6, tumIller: 12, toplamLimit: 50 } });
  assert.ok(toplam.includes("Tüm İller Toplamı: 12 / 50"), toplam);
});

test("Diyanet kartı: kalan hak hesabı, aşım ve hata durumu", () => {
  const a = yukle("kota.js");
  const kart = (dq) => metin(a.js(`diyanetCard(${JSON.stringify(dq)})`));
  const satirli = kart({ ok: true, veri: { role: "Admin", daily: [{ resultName: "PrayerTime", benefit: 10, totalUsed: 3, lines: [{ parameter: "Monthly", used: 3, remainingUse: 7 }] }] } });
  assert.ok(satirli.includes("Rol: Admin · Günlük Hak"), satirli);
  assert.ok(satirli.includes("PrayerTime (Monthly): Kalan 7 / 10"), satirli);
  const satirsiz = kart({ ok: true, veri: { daily: [{ controllerName: "Quota", benefit: 10, totalUsed: 4, totalExceeded: 2 }] } });
  assert.ok(satirsiz.includes("Quota: Kalan 6 / 10"), satirsiz);
  assert.ok(satirsiz.includes("Aşım sayısı: 2"), satirsiz);
  const asan = kart({ ok: true, veri: { daily: [{ resultName: "X", benefit: 5, totalUsed: 9 }] } });
  assert.ok(asan.includes("Kalan 0 / 5"), asan); // negatif olmaz
  assert.ok(kart({ ok: true, veri: { daily: [] } }).includes("Bugün kullanım yok"));
  assert.ok(kart({ ok: false, hata: "Diyanet zaman aşımı" }).includes("Alınamadı: Diyanet zaman aşımı"));
  assert.ok(kart({ ok: true, veri: { role: "A" } }).includes("Diyanet yanıt verdi:")); // bilinmeyen biçim: ham yanıt gösterilir
});

test("Başarılı yanıtta rapor gösterilir; istek doğru adrese ve (varsa) Bearer şifresiyle gider", async () => {
  const a = yukle("kota.js", { onDepo: { "kota.key.v1": "sifrem" } });
  await bekle();
  let son;
  a.fetchAyarla(async (url, opts) => { son = { url, opts }; return yanit(kotaYaniti()); });
  await a.js("load()");
  assert.equal(son.url, WORKER + "/?kota=1&stateId=539");
  assert.equal(son.opts.headers.Authorization, "Bearer sifrem");
  assert.equal(son.opts.credentials, "omit");
  assert.equal(a.ogeAl("report").hidden, false);
  assert.equal(a.ogeAl("keyForm").hidden, true);
  assert.match(a.ogeAl("stamp").textContent, /^Son güncelleme: \d\d:\d\d:\d\d$/);
  assert.equal(mesaj(a), "");
});

test("Şifre yoksa istek başlıksız gider", async () => {
  const a = yukle("kota.js");
  await bekle();
  let son;
  a.fetchAyarla(async (url, opts) => { son = opts; return yanit(kotaYaniti()); });
  await a.js("load()");
  assert.equal(JSON.stringify(son.headers), "{}");
});

test("Şifre gerekli (403): form açılır; yanlış şifre silinir", async () => {
  const gerekli = yukle("kota.js");
  await bekle();
  gerekli.fetchAyarla(async () => yanit({ success: false, message: "Bu sayfa için anahtar gerekli" }, { durum: 403 }));
  await gerekli.js("load()");
  assert.equal(gerekli.ogeAl("keyForm").hidden, false);
  assert.equal(gerekli.ogeAl("report").hidden, true);
  assert.equal(mesaj(gerekli), "Bu sayfa için şifre gerekli.");

  const yanlis = yukle("kota.js", { onDepo: { "kota.key.v1": "yanlis" } });
  await bekle();
  yanlis.fetchAyarla(async () => yanit({ success: false, message: "Bu sayfa için anahtar gerekli" }, { durum: 403 }));
  await yanlis.js("load()");
  assert.equal(yanlis.depo.getItem("kota.key.v1"), null);
  assert.equal(mesaj(yanlis), "Şifre yanlış. Tekrar dene.");
});

test("Diğer hatalar: izinsiz adres, sunucu hatası, beklenmeyen yanıt, ağ yok, zaman aşımı", async () => {
  const a = yukle("kota.js");
  await bekle();
  const dene = async (fn) => { a.fetchAyarla(fn); await a.js("load()"); return mesaj(a); };
  assert.match(await dene(async () => yanit({ success: false, message: "Bu siteden erişime izin verilmiyor" }, { durum: 403 })), /Worker’da izinli değil/);
  assert.equal(await dene(async () => yanit({ success: false, message: "Diyanet'e ulaşılamadı" }, { durum: 502 })), "Diyanet'e ulaşılamadı");
  assert.equal(await dene(async () => yanit({}, { durum: 500 })), "Sunucu hatası (500).");
  assert.match(await dene(async () => yanit({ yok: 1 })), /beklenmeyen yanıt/);
  assert.equal(await dene(() => Promise.reject(new TypeError("x"))), "Worker’a ulaşılamadı. İnternet bağlantını kontrol et.");
  const zamanAsimi = Object.assign(new Error("abort"), { name: "AbortError" });
  assert.match(await dene(() => Promise.reject(zamanAsimi)), /zaman aşımına uğradı/);
  assert.equal(a.ogeAl("report").hidden, true);
});

test("Çok fazla yanlış deneme (429): Worker'ın mesajı gösterilir, kayıtlı şifre silinmez", async () => {
  const a = yukle("kota.js", { onDepo: { "kota.key.v1": "sifrem" } });
  await bekle();
  a.fetchAyarla(async () => yanit({ success: false, message: "Çok fazla yanlış şifre denemesi. 10 dakika sonra tekrar deneyin" }, { durum: 429 }));
  await a.js("load()");
  assert.equal(mesaj(a), "Çok fazla yanlış şifre denemesi. 10 dakika sonra tekrar deneyin");
  assert.equal(a.depo.getItem("kota.key.v1"), "sifrem");
  assert.equal(a.ogeAl("report").hidden, true);
});

test("Sayfa yanlış adresten açılmışsa ağ hatasında nedeni söyler", async () => {
  const a = yukle("kota.js", { origin: "https://baska.example" });
  await bekle();
  a.fetchAyarla(() => Promise.reject(new TypeError("x")));
  await a.js("load()");
  assert.match(mesaj(a), /baska\.example adresinden açılmış/);
});

test("Şifre formu: boş şifre reddedilir, geçerli şifre kaydedilir ve yeniden yüklenir, silinebilir", async () => {
  const a = yukle("kota.js");
  await bekle();
  a.fetchAyarla(async () => yanit(kotaYaniti()));
  a.ogeAl("keyInput").value = "   ";
  await a.tetikle("keyForm", "submit");
  assert.equal(mesaj(a), "Şifre boş olamaz.");
  assert.equal(a.depo.getItem("kota.key.v1"), null);

  a.ogeAl("keyInput").value = "  yeni-sifre ";
  const once = a.istekler.length;
  await a.tetikle("keyForm", "submit");
  await bekle();
  assert.equal(a.depo.getItem("kota.key.v1"), "yeni-sifre"); // kenar boşlukları atılır
  assert.equal(a.ogeAl("keyInput").value, "");               // kutu temizlenir
  assert.equal(a.istekler.length, once + 1);

  await a.tetikle("clearKeyBtn", "click");
  assert.equal(a.depo.getItem("kota.key.v1"), null);
  assert.equal(mesaj(a), "Şifre bu cihazdan silindi.");
});

test("İl değişince seçim kaydedilir ve o ilin kotası istenir", async () => {
  const a = yukle("kota.js");
  await bekle();
  a.fetchAyarla(async () => yanit(kotaYaniti()));
  a.ogeAl("ilSel").value = "506";
  await a.tetikle("ilSel", "change");
  await bekle();
  assert.equal(a.depo.getItem("kota.il.v1"), "506");
  assert.ok(a.istekler.at(-1).endsWith("&stateId=506"), a.istekler.at(-1));
});

test("Son hata kartı yalnızca hata varsa gösterilir", async () => {
  const a = yukle("kota.js");
  await bekle();
  a.fetchAyarla(async () => yanit(kotaYaniti({ sonHata: { mesaj: "Diyanet zaman aşımı", zaman: Date.parse("2026-12-03T07:00:00Z") } })));
  await a.js("load()");
  const kartlar = a.ogeAl("cards").children;
  assert.equal(kartlar.length, 3);
  assert.ok(metin(kartlar[2]).includes("Diyanet zaman aşımı (2026-12-03 10:00)"), metin(kartlar[2]));
  a.fetchAyarla(async () => yanit(kotaYaniti()));
  await a.js("load()");
  assert.equal(a.ogeAl("cards").children.length, 2);
});
