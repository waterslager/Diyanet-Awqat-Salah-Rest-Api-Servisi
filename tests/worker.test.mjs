// worker.js: erişim kuralları, önbellek, günlük sınır, kesinti dayanıklılığı, kota ve durum uç noktaları.
// Gerçek Diyanet'e hiç istek gitmez; sahte Diyanet ve sahte KV kullanılır.
import test from "node:test";
import assert from "node:assert/strict";
import { yeniWorker, sahteDiyanet, saatiAyarla, saatiGeriAl, saatiIlerlet, gunMetni, gunSatiri } from "./yardimci.mjs";

const BASLANGIC = "2026-12-03T07:00:00Z"; // 03.12.2026 10:00 İstanbul
const DK = 60 * 1000, SAAT = 60 * DK;

// Her testte: saat sabitlenir, sahte Diyanet kurulur, test bitince eski haline döner.
async function ortam(t, diyanetAyar = {}, envEk = {}, secenek = {}) {
  const gercekFetch = globalThis.fetch;
  saatiAyarla(BASLANGIC);
  t.after(() => { globalThis.fetch = gercekFetch; saatiGeriAl(); });
  const d = sahteDiyanet(diyanetAyar);
  const w = await yeniWorker(envEk, secenek);
  return { d, w };
}
const govde = (r) => r.json();
const hata = (r) => decodeURIComponent(r.headers.get("X-Error") || "");
const monthlySayisi = (d) => d.cagrilar.filter((u) => u.startsWith("/api/PrayerTime/Monthly/")).length;

// ---------- erişim kuralları ----------
test("stateId yalnızca 500–580 arası 3 haneli sayı olabilir", async (t) => {
  const { d, w } = await ortam(t);
  for (const q of ["", "stateId=abc", "stateId=499", "stateId=581", "stateId=5390", "stateId=53"]) {
    const r = await w.istek(q);
    assert.equal(r.status, 400, q);
  }
  assert.equal(d.cagrilar.length, 0); // Diyanet'e hiç gidilmedi
  assert.equal((await w.istek("stateId=500")).status, 200);
  assert.equal((await w.istek("stateId=580")).status, 200);
});

test("İzinli olmayan site 403 alır, Diyanet'e gidilmez", async (t) => {
  const { d, w } = await ortam(t);
  const r = await w.istek("stateId=539", { baslik: { Origin: "https://kotu.example" } });
  assert.equal(r.status, 403);
  assert.equal((await govde(r)).message, "Bu siteden erişime izin verilmiyor");
  assert.equal(d.cagrilar.length, 0);
});

test("ALLOWED_ORIGIN tanımlıyken Origin'siz istek reddedilir; doğru anahtarla geçer", async (t) => {
  const { d, w } = await ortam(t, {}, { KOTA_KEY: "anahtar-123" });
  const r = await w.istek("stateId=539", { originGonder: false });
  assert.equal(r.status, 403);
  assert.match((await govde(r)).message, /yalnızca uygulama içinden/);
  assert.equal(d.cagrilar.length, 0);
  assert.equal((await w.istek("stateId=539&key=anahtar-123", { originGonder: false })).status, 200);
});

test("ALLOWED_ORIGIN tanımlı değilse herkese açıktır (CORS '*')", async (t) => {
  const { w } = await ortam(t, {}, { ALLOWED_ORIGIN: "" });
  const r = await w.istek("stateId=539", { originGonder: false });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "*");
});

test("İzinli origin'e kendi adresi döner; OPTIONS ve GET dışı yöntemler", async (t) => {
  const { w } = await ortam(t);
  const r = await w.istek("stateId=539");
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), w.origin);
  const o = await w.istek("kota=1", { yontem: "OPTIONS" });
  assert.equal(o.status, 204);
  assert.equal(o.headers.get("Access-Control-Allow-Methods"), "GET, OPTIONS");
  assert.equal(o.headers.get("Access-Control-Allow-Headers"), "Authorization");
  assert.equal((await w.istek("stateId=539", { yontem: "OPTIONS", baslik: { Origin: "https://kotu.example" } })).status, 403);
  assert.equal((await w.istek("stateId=539", { yontem: "POST" })).status, 405);
});

test("Güvenlik başlıkları her yanıtta bulunur", async (t) => {
  const { w } = await ortam(t);
  for (const q of ["stateId=539", "stateId=abc", "status=1"]) {
    const r = await w.istek(q);
    assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff", q);
    assert.equal(r.headers.get("Referrer-Policy"), "no-referrer", q);
    assert.equal(r.headers.get("Cache-Control"), "no-store", q);
    assert.equal(r.headers.get("Vary"), "Origin", q);
  }
});

// ---------- vakit verisi ve önbellek ----------
test("İlk istek Diyanet'ten canlı çeker, ikincisi önbellekten verir", async (t) => {
  const { d, w } = await ortam(t);
  const r1 = await w.istek("stateId=539");
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get("X-Source"), "live");
  assert.equal(r1.headers.get("X-City"), "9541 ISTANBUL (exact)");
  const gun = await govde(r1);
  assert.equal(gun.length, 3);
  assert.deepEqual(gun[0], {
    MiladiTarihKisaIso8601: gunMetni(0), HicriTarihUzun: "1 Muharrem 1448",
    Imsak: "05:00", Gunes: "06:30", Ogle: "12:00", Ikindi: "15:00", Aksam: "18:00", Yatsi: "19:30"
  });
  assert.deepEqual(d.cagrilar, ["/Auth/Login", "/api/Place/Cities/539", "/api/PrayerTime/Monthly/9541"]);

  const r2 = await w.istek("stateId=539");
  assert.equal(r2.headers.get("X-Source"), "cache");
  assert.equal(r2.headers.get("X-Cached-At"), r1.headers.get("X-Cached-At"));
  assert.equal(d.cagrilar.length, 3); // yeni Diyanet isteği yok
});

test("Diyanet'ten gelen farklı tarih biçimleri ve bozuk satırlar", async (t) => {
  const { w } = await ortam(t, {
    aylik: [
      0,
      gunSatiri(1, { gregorianDateShort: undefined, gregorianDateShortIso8601: "2026-12-04T00:00:00" }), // ISO tarih
      gunSatiri(2, { fajr: "yok" })                                                                       // bozuk saat → atılır
    ]
  });
  const gun = await govde(await w.istek("stateId=539"));
  assert.deepEqual(gun.map((x) => x.MiladiTarihKisaIso8601), ["03.12.2026", "04.12.2026"]);
});

test("'Anlık canlı' istek önbelleği atlar; NOCACHE_MIN_MINUTES varsa sıklık sınırlanır", async (t) => {
  const { d, w } = await ortam(t, {}, { NOCACHE_MIN_MINUTES: "30" });
  await w.istek("stateId=539");
  const r = await w.istek("stateId=539&nocache=1");
  assert.equal(r.headers.get("X-Source"), "cache-throttled");
  assert.equal(monthlySayisi(d), 1);
  saatiIlerlet(31 * DK);
  assert.equal((await w.istek("stateId=539&nocache=1")).headers.get("X-Source"), "live");
  assert.equal(monthlySayisi(d), 2);
});

test("Varsayılanda anlık canlı istek her seferinde Diyanet'e gider", async (t) => {
  const { d, w } = await ortam(t);
  await w.istek("stateId=539");
  assert.equal((await w.istek("stateId=539&nocache=true")).headers.get("X-Source"), "live");
  assert.equal(monthlySayisi(d), 2);
});

test("24 saati geçen kayıt yenilenir; yeni veriyle 'dünün' kaydı korunur", async (t) => {
  const { w } = await ortam(t);
  const dun = gunMetni(0);
  await w.istek("stateId=539");
  saatiIlerlet(25 * SAAT);
  const r = await w.istek("stateId=539");
  assert.equal(r.headers.get("X-Source"), "live");
  const gun = await govde(r);
  assert.deepEqual(gun.map((x) => x.MiladiTarihKisaIso8601), [dun, gunMetni(0), gunMetni(1), gunMetni(2)]);
});

test("Eski kayıtlar iki günden eskiyse birleşimden çıkar", async (t) => {
  const { w } = await ortam(t);
  const eski = gunMetni(0);
  await w.istek("stateId=539");
  saatiIlerlet(49 * SAAT);
  const gun = await govde(await w.istek("stateId=539"));
  assert.ok(!gun.some((x) => x.MiladiTarihKisaIso8601 === eski));
});

test("Yarının kaydı aylıkta yoksa haftalıkla tamamlanır", async (t) => {
  const { d, w } = await ortam(t, { aylik: [0], haftalik: [0, 1, 2] });
  const gun = await govde(await w.istek("stateId=539"));
  assert.deepEqual(gun.map((x) => x.MiladiTarihKisaIso8601), [gunMetni(0), gunMetni(1), gunMetni(2)]);
  assert.ok(d.cagrilar.includes("/api/PrayerTime/Weekly/9541"));
});

test("Yarının kaydı hâlâ yoksa kayıt saatte bir yeniden denenir", async (t) => {
  const { d, w } = await ortam(t, { aylik: [0], haftalik: [] });
  await w.istek("stateId=539");
  saatiIlerlet(30 * DK);
  assert.equal((await w.istek("stateId=539")).headers.get("X-Source"), "cache");
  assert.equal(monthlySayisi(d), 1);
  saatiIlerlet(31 * DK);
  assert.equal((await w.istek("stateId=539")).headers.get("X-Source"), "live");
  assert.equal(monthlySayisi(d), 2);
});

// ---------- günlük sınır ----------
test("Günlük sınır dolunca son kayıt verilir (limit); ertesi gün sayaç sıfırlanır", async (t) => {
  const { d, w } = await ortam(t, {}, { DAILY_LIVE_LIMIT: "2" });
  assert.equal((await w.istek("stateId=539&nocache=1")).headers.get("X-Source"), "live");
  assert.equal((await w.istek("stateId=539&nocache=1")).headers.get("X-Source"), "live");
  const r = await w.istek("stateId=539&nocache=1");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Source"), "limit");
  assert.equal(hata(r), "Günlük sınır doldu");
  assert.equal(monthlySayisi(d), 2);
  saatiIlerlet(24 * SAAT);
  assert.equal((await w.istek("stateId=539&nocache=1")).headers.get("X-Source"), "live");
});

test("Sınır her il için ayrıdır; toplam sınır tanımlıysa iller toplamı da sınırlanır", async (t) => {
  const ayri = await ortam(t, {}, { DAILY_LIVE_LIMIT: "1" });
  assert.equal((await ayri.w.istek("stateId=539")).headers.get("X-Source"), "live");
  assert.equal((await ayri.w.istek("stateId=506")).headers.get("X-Source"), "live"); // başka il, kendi hakkı
  const toplam = await ortam(t, {}, { DAILY_TOTAL_LIMIT: "1" });
  assert.equal((await toplam.w.istek("stateId=539")).status, 200);
  const r = await toplam.w.istek("stateId=506");
  assert.equal(r.status, 429);
  assert.match((await govde(r)).message, /^Günlük toplam sınır doldu/);
});

test("DAILY_LIVE_LIMIT=0 ya da geçersiz değer 'sınırsız' değil, varsayılan 10 olur", async (t) => {
  const { d, w } = await ortam(t, {}, { DAILY_LIVE_LIMIT: "0" });
  for (let i = 0; i < 11; i++) await w.istek("stateId=539&nocache=1");
  assert.equal(monthlySayisi(d), 10);
});

// ---------- kesinti dayanıklılığı ----------
test("Diyanet çökünce son kayıt gösterilir (stale), bekleme süresince Diyanet'e gidilmez", async (t) => {
  const { d, w } = await ortam(t);
  await w.istek("stateId=539");
  saatiIlerlet(25 * SAAT);
  d.ayar.kesinti = true;
  d.cagrilar.length = 0;
  const r = await w.istek("stateId=539");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Source"), "stale");
  assert.match(hata(r), /Diyanet'e ulaşılamadı/);
  const sayi = d.cagrilar.length;
  const r2 = await w.istek("stateId=539");
  assert.equal(r2.headers.get("X-Source"), "stale");
  assert.equal(d.cagrilar.length, sayi); // 10 dk bekleme: yeni deneme yok
  saatiIlerlet(11 * DK);
  d.ayar.kesinti = false;
  assert.equal((await w.istek("stateId=539")).headers.get("X-Source"), "live"); // bekleme bitti, toparlandı
});

test("Hiç kayıt yokken kesinti: 5 istek Diyanet'e yalnızca 1 kez gider; anlık canlı istek beklemeyi atlar", async (t) => {
  const { d, w } = await ortam(t, { kesinti: true });
  for (let i = 0; i < 5; i++) assert.equal((await w.istek("stateId=539")).status, 502);
  assert.equal(d.cagrilar.length, 1);
  await w.istek("stateId=539&nocache=1");
  assert.equal(d.cagrilar.length, 2);
  d.ayar.kesinti = false;
  assert.equal((await w.istek("stateId=539&nocache=1")).headers.get("X-Source"), "live");
  assert.equal((await w.istek("stateId=539")).headers.get("X-Source"), "cache");
});

test("Giriş adresi 404 verirse diğer adres denenir ve hatırlanır; 401'de yeniden giriş yapılır", async (t) => {
  const { d, w } = await ortam(t, { login404: true, monthly401Bir: true });
  const r = await w.istek("stateId=539");
  assert.equal(r.status, 200);
  assert.ok(d.cagrilar.includes("/Auth/Login") && d.cagrilar.includes("/api/Auth/Login"));
  assert.equal(d.login, 2); // 401 sonrası ikinci giriş
  saatiIlerlet(26 * DK); // erişim anahtarı süresi doldu
  d.cagrilar.length = 0;
  await w.istek("stateId=539&nocache=1");
  assert.equal(d.cagrilar.find((u) => u.includes("Login")), "/api/Auth/Login"); // doğrudan çalışan adres
});

test("Giriş bilgisi tanımlı değilse anlaşılır hata verir", async (t) => {
  const { w } = await ortam(t, {}, { DIYANET_EMAIL: "", DIYANET_PASSWORD: "" });
  const r = await w.istek("stateId=539");
  assert.equal(r.status, 502);
  assert.match((await govde(r)).message, /DIYANET_EMAIL \/ DIYANET_PASSWORD tanımlı değil/);
});

test("KV bağlı değilse bellek içi önbellekle çalışır", async (t) => {
  const { d, w } = await ortam(t, {}, {}, { kvYok: true });
  assert.equal((await w.istek("stateId=539")).headers.get("X-Source"), "live");
  assert.equal((await w.istek("stateId=539")).headers.get("X-Source"), "cache");
  assert.equal(monthlySayisi(d), 1);
});

test("İlçe eşleşmesi: il adıyla aynı ilçe 'exact', yoksa 'MERKEZ'", async (t) => {
  const { w } = await ortam(t);
  assert.equal((await w.istek("stateId=539")).headers.get("X-City"), "9541 ISTANBUL (exact)");
  assert.equal((await w.istek("stateId=506")).headers.get("X-City"), "9006 MERKEZ (merkez)");
});

// ---------- kota ve durum uç noktaları ----------
test("Kota: anahtarsız/yanlış anahtar 403; doğru anahtarla veri gelir ve gizli alanlar ayıklanır", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "gizli-anahtar" });
  await w.istek("stateId=539");
  assert.equal((await w.istek("kota=1")).status, 403);
  assert.equal((await w.istek("kota=1", { baslik: { Authorization: "Bearer yanlis" } })).status, 403);
  const r = await w.istek("kota=1&stateId=539", { baslik: { Authorization: "Bearer gizli-anahtar" } });
  assert.equal(r.status, 200);
  const metin = await r.text();
  for (const gizli of ["gizli@posta.com", "gizliKullanici", "gizliSifre", "password", "email", "userName"]) assert.ok(!metin.includes(gizli), gizli);
  const j = JSON.parse(metin);
  assert.equal(j.success, true);
  assert.deepEqual(j.sayac, { kullanilan: 1, limit: 10, kalan: 9, tumIller: 1, toplamLimit: null });
  assert.deepEqual(j.il, { id: "539", ad: "İstanbul" });
  assert.deepEqual(j.ilce, { id: "9541", ad: "Merkez" });
  assert.equal(j.diyanet.ok, true);
  assert.equal(j.diyanet.veri.role, "Admin");
  assert.equal(j.diyanet.veri.daily[0].benefit, 10);
  assert.equal(j.sonHata, null);
});

test("Kota: anahtar adres çubuğundaki ?key= ile de çalışır; izinsiz site yine reddedilir; Origin'siz geçer", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "k1" });
  assert.equal((await w.istek("kota=1&key=k1", { originGonder: false })).status, 200);
  assert.equal((await w.istek("kota=1&key=k1", { baslik: { Origin: "https://kotu.example" } })).status, 403);
});

test("Kota: Diyanet kota sorgusu başarısız olsa da sayfa Worker sayacını verir", async (t) => {
  const { d, w } = await ortam(t, {}, { KOTA_KEY: "k1" });
  d.ayar.kesinti = true;
  const j = await govde(await w.istek("kota=1", { baslik: { Authorization: "Bearer k1" } }));
  assert.equal(j.success, true);
  assert.equal(j.diyanet.ok, false);
  assert.match(j.diyanet.hata, /Diyanet'e ulaşılamadı/);
  assert.equal(j.sayac.kullanilan, 0);
});

test("Kota: son hata kaydı gösterilir", async (t) => {
  const { d, w } = await ortam(t, { kesinti: true }, { KOTA_KEY: "k1" });
  await w.istek("stateId=539");
  d.ayar.kesinti = false;
  const j = await govde(await w.istek("kota=1", { baslik: { Authorization: "Bearer k1" } }));
  assert.match(j.sonHata.mesaj, /Diyanet'e ulaşılamadı/);
});

test("Durum sayfası: anahtarsız yalnızca ayakta mı + sürüm; anahtarla ayrıntı (şifre asla yok)", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "k1", DIYANET_PASSWORD: "cok-gizli-sifre", DIYANET_EMAIL: "benim@posta.com" });
  await w.istek("stateId=539");
  const acik = await govde(await w.istek("status=1&stateId=539"));
  assert.deepEqual(Object.keys(acik).sort(), ["success", "surum"]);
  const r = await w.istek("status=1&stateId=539", { baslik: { Authorization: "Bearer k1" } });
  const metin = await r.text();
  assert.ok(!metin.includes("cok-gizli-sifre") && !metin.includes("benim@posta.com"));
  const j = JSON.parse(metin);
  assert.equal(j.kv_bagli, true);
  assert.equal(j.giris_bilgisi_tanimli, true);
  assert.equal(j.origin_zorunlu, true);
  assert.equal(j.gunluk_limit, 10);
  assert.equal(j.ilce, "9541 ISTANBUL (exact)");
  assert.equal(j.bugun_cekim, 1);
  assert.equal(j.kalan, 9);
  assert.equal(j.son_hata, "yok");
});

test("Durum sayfası sürümü dosyadaki SURUM ile aynıdır", async (t) => {
  const { w } = await ortam(t);
  const { oku } = await import("./yardimci.mjs");
  const surum = Number(/const SURUM = (\d+);/.exec(oku("worker.js"))[1]);
  assert.equal((await govde(await w.istek("status=1"))).surum, surum);
});

// ---------- yanlış şifre denemesi sınırı ----------
const DOGRU = { Authorization: "Bearer dogru-sifre" };
const YANLIS = { Authorization: "Bearer yanlis" };
const kotaIstegi = (w, baslik, ek = {}) => w.istek("kota=1", { baslik, ...ek });
async function yanlisDene(w, adet, ekBaslik = {}) {
  const kodlar = [];
  for (let i = 0; i < adet; i++) kodlar.push((await kotaIstegi(w, { ...YANLIS, ...ekBaslik })).status);
  return kodlar;
}

test("5 yanlış şifreden sonra 429 gelir; kilit sürerken doğru şifre de kabul edilmez; Diyanet'e gidilmez", async (t) => {
  const { d, w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  assert.deepEqual(await yanlisDene(w, 5), [403, 403, 403, 403, 403]);
  const r = await kotaIstegi(w, YANLIS);
  assert.equal(r.status, 429);
  const j = await govde(r);
  assert.equal(j.success, false);
  assert.match(j.message, /^Çok fazla yanlış şifre denemesi\. 10 dakika sonra tekrar deneyin$/);
  const bekle = Number(r.headers.get("Retry-After"));
  assert.ok(bekle > 0 && bekle <= 600, "Retry-After " + bekle);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 429); // doğru şifre de reddedilir
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), w.origin);   // CORS/güvenlik başlıkları 429'da da var
  assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(d.cagrilar.length, 0);
});

test("Kilit süresi dolunca doğru şifre yeniden çalışır", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await yanlisDene(w, 5);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 429);
  saatiIlerlet(9 * DK);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 429);
  saatiIlerlet(2 * DK);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 200);
  assert.deepEqual(await yanlisDene(w, 5), [403, 403, 403, 403, 403]); // sayaç sıfırdan başlar
});

test("Normal vakit istekleri ve anahtarsız durum sayfası kilitten etkilenmez", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await yanlisDene(w, 6);
  assert.equal((await w.istek("stateId=539")).status, 200);
  assert.equal((await w.istek("status=1")).status, 200);
  assert.equal((await w.istek("stateId=539&nocache=1")).status, 200);
});

test("Anahtar hiç gönderilmeyen istekler (ilk ziyaret) yanlış deneme sayılmaz", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  for (let i = 0; i < 12; i++) assert.equal((await kotaIstegi(w, {})).status, 403);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 200);
});

test("Doğru şifre sayaç sıfırlar: 4 yanlış + doğru + 4 yanlış kilitlemez", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await yanlisDene(w, 4);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 200);
  assert.deepEqual(await yanlisDene(w, 4), [403, 403, 403, 403]);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 200);
});

test("Kilit adrese özeldir: başka adres etkilenmez", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await yanlisDene(w, 6, { "CF-Connecting-IP": "203.0.113.5" });
  assert.equal((await kotaIstegi(w, { ...DOGRU, "CF-Connecting-IP": "203.0.113.5" })).status, 429);
  assert.equal((await kotaIstegi(w, { ...DOGRU, "CF-Connecting-IP": "203.0.113.6" })).status, 200);
});

test("IPv6'da aynı /64 bloğu tek adres sayılır (yazım biçimi fark etmez)", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  const ipler = ["2001:db8::1", "2001:0db8:0:0::2", "2001:DB8:0:0:aaaa:bbbb:cccc:dddd", "2001:db8:0:0:1::5", "2001:db8::9"];
  for (const ip of ipler) await kotaIstegi(w, { ...YANLIS, "CF-Connecting-IP": ip });
  assert.equal((await kotaIstegi(w, { ...DOGRU, "CF-Connecting-IP": "2001:db8::77" })).status, 429);
  assert.equal((await kotaIstegi(w, { ...DOGRU, "CF-Connecting-IP": "2001:db8:0:1::1" })).status, 200); // başka /64
});

test("Adres çubuğundan ?key= ile yapılan yanlış denemeler de sayılır (vakit ve durum adresinde dahil)", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await w.istek("stateId=539&key=a", { originGonder: false });
  await w.istek("stateId=539&key=b", { originGonder: false });
  await w.istek("status=1&key=c");
  await w.istek("kota=1&key=d");
  await w.istek("stateId=539&key=e", { originGonder: false });
  assert.equal((await kotaIstegi(w, DOGRU)).status, 429);
  assert.equal((await w.istek("stateId=539&key=dogru-sifre", { originGonder: false })).status, 429);
});

test("Ayarlar: KEY_FAIL_LIMIT ve KEY_FAIL_WINDOW_MIN değiştirilebilir; geçersiz değer varsayılana döner", async (t) => {
  const ozel = await ortam(t, {}, { KOTA_KEY: "dogru-sifre", KEY_FAIL_LIMIT: "2", KEY_FAIL_WINDOW_MIN: "1" });
  assert.deepEqual(await yanlisDene(ozel.w, 2), [403, 403]);
  const r = await kotaIstegi(ozel.w, DOGRU);
  assert.equal(r.status, 429);
  assert.match((await govde(r)).message, /1 dakika sonra/);
  saatiIlerlet(61 * 1000);
  assert.equal((await kotaIstegi(ozel.w, DOGRU)).status, 200);

  const gecersiz = await ortam(t, {}, { KOTA_KEY: "dogru-sifre", KEY_FAIL_LIMIT: "0", KEY_FAIL_WINDOW_MIN: "abc" });
  assert.deepEqual(await yanlisDene(gecersiz.w, 5), [403, 403, 403, 403, 403]);
  assert.equal((await kotaIstegi(gecersiz.w, DOGRU)).status, 429);
});

test("KOTA_KEY tanımlı değilse sınır devreye girmez", async (t) => {
  const { w } = await ortam(t);
  for (let i = 0; i < 12; i++) assert.equal((await kotaIstegi(w, YANLIS)).status, 200);
});

test("KV bağlı değilken de çalışır (bellek yedeği)", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" }, { kvYok: true });
  await yanlisDene(w, 5);
  assert.equal((await kotaIstegi(w, DOGRU)).status, 429);
});

test("Kilitliyken durum sayfası da anahtarlı istekte 429 verir; ayar değerleri durum sayfasında görünür", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre", KEY_FAIL_LIMIT: "3" });
  const j = await govde(await w.istek("status=1", { baslik: DOGRU }));
  assert.equal(j.yanlis_sifre_limit, 3);
  assert.equal(j.yanlis_sifre_kilit_dk, 10);
  await yanlisDene(w, 3);
  assert.equal((await w.istek("status=1", { baslik: DOGRU })).status, 429);
});

test("Kilit KV'ye yalnızca yanlış denemede yazılır; kilitliyken ve normal isteklerde yazılmaz", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await w.istek("stateId=539");
  const once = [...w.kv.m.keys()].filter((k) => k.startsWith("kfail:")).length;
  assert.equal(once, 0);
  await yanlisDene(w, 5);
  const yazimlar = new Map([...w.kv.m].filter(([k]) => k.startsWith("kfail:")));
  assert.equal(yazimlar.size, 1);
  const kayit = JSON.parse([...yazimlar.values()][0].d);
  assert.equal(kayit.n, 5);
  for (let i = 0; i < 20; i++) await kotaIstegi(w, YANLIS); // kilitli: sayaç artmaz
  assert.equal(JSON.parse(w.kv.m.get([...yazimlar.keys()][0]).d).n, 5);
});

test("Kilit ilk yanlış denemeden itibaren 10 dk sürer; sonraki denemeler süreyi uzatmaz", async (t) => {
  const { w } = await ortam(t, {}, { KOTA_KEY: "dogru-sifre" });
  await yanlisDene(w, 1);
  saatiIlerlet(9 * DK);
  await yanlisDene(w, 4);                       // 5. yanlış deneme: kilit başladı, bitişi ilk denemeden 10 dk sonra
  assert.equal((await kotaIstegi(w, DOGRU)).status, 429);
  saatiIlerlet(2 * DK);                         // ilk denemeden 11 dk sonra
  assert.equal((await kotaIstegi(w, DOGRU)).status, 200);
});
