// Diyanet (awqatsalah.diyanet.gov.tr) için ara sunucu (proxy) - Cloudflare Worker
//
// Kullanım:
//   Önbellekli : https://<worker-adresi>/?stateId=539&il=İSTANBUL
//   Anlık canlı: https://<worker-adresi>/?stateId=539&il=İSTANBUL&nocache=1
//   Durum kontrolü (şifre göstermez): https://<worker-adresi>/?status=1
//   Kota verisi (JSON; görünümü kota.html çizer): https://<worker-adresi>/?kota=1  + başlık "Authorization: Bearer <KOTA_KEY>"  (isteğe bağlı il: &stateId=539)
//
// Gizli ayarlar (Secret): DIYANET_EMAIL, DIYANET_PASSWORD
// Bağlantı (Binding, önerilir): KV, değişken adı CACHE  -> önbellek kalıcı olur
// İsteğe bağlı ayarlar (Variable):
//   ALLOWED_ORIGIN       izinli site(ler); virgülle birden fazla yazılabilir. Yalnızca "origin" yazılır: https://kullanici.github.io
//                        (sonuna / ya da /depo-adi EKLEMEYİN). Tanımlıysa başka siteden gelen tarayıcı istekleri 403 ile reddedilir.
//                        Tanımlıysa vakit istekleri Origin başlığı olmadan da reddedilir (adres çubuğu/bot); status ve kota uç noktaları muaftır.
//   NOCACHE_MIN_MINUTES  "anlık canlı" isteklerinin aynı il için en sık kaç dakikada bir Diyanet'e gideceği (varsayılan 0 = sınır yok)
//   DAILY_LIVE_LIMIT     HER İL için ayrı günlük en fazla Diyanet çekme sayısı (varsayılan 10).
//                        Diyanet kotası il (ilçe) bazında tutulur: her il için günlük 10 hak.
//   DAILY_TOTAL_LIMIT    (isteğe bağlı) tüm iller toplamı günlük sınır. Tanımlı değilse toplam sınır YOKTUR.
//   KOTA_KEY             tanımlıysa /?kota=1 yalnızca doğru anahtarla yanıt verir: "Authorization: Bearer <KOTA_KEY>" başlığı
//                        (adres çubuğunda denemek için &key=<değer> de çalışır; ama adres loglara girer)
//                        Aynı anahtar /?status=1 ayrıntılarını da korur (anahtarsız istek yalnızca {success, surum} görür).
//   KEY_FAIL_LIMIT       aynı adresten (IPv6'da /64 bloğu) KOTA_KEY için en çok kaç YANLIŞ deneme yapılabileceği (varsayılan 5).
//                        Dolunca süre bitene kadar kota ve anahtarlı istekler 429 alır; bu sürede doğru şifre de kabul edilmez.
//                        Normal vakit istekleri (anahtarsız) bundan etkilenmez.
//   KEY_FAIL_WINDOW_MIN  yanlış denemelerin sayıldığı ve kilidin sürdüğü süre, dakika (varsayılan 10)
//   Kalan hak kontrolü: https://<worker-adresi>/?status=1&stateId=539&key=<KOTA_KEY>  (bugun_cekim / gunluk_limit)
//
// Yanıt başlıkları: X-Source = live | cache | cache-throttled | stale | limit ,  X-Cached-At = verinin alındığı an (ms),
//                    X-Error = (yalnızca stale/limit durumunda) Diyanet'ten taze veri alınamama sebebi (URL kodlu),
//                    X-City = vakitleri alınan Diyanet ilçe kimliği ve adı (ör. "9541 ISTANBUL (exact)")

const BASE = "https://awqatsalah.diyanet.gov.tr";
const FRESH_MS = 24 * 60 * 60 * 1000;      // vakitler 24 saat taze sayılır
const STALE_TTL = 35 * 24 * 60 * 60;       // yedek olarak 35 gün saklanır
const CITY_TTL = 30 * 24 * 60 * 60;        // il -> merkez ilçe eşleşmesi 30 gün
const TOKEN_TTL = 25 * 60;                 // erişim anahtarı 25 dk
const FAIL_COOLDOWN = 10 * 60;             // Diyanet hata verirse 10 dk yeniden denenmez ("anlık canlı" isteği bu beklemeyi atlar)
const SURUM = 25;                        // durum sayfasında görünen sürüm numarası
const RECHECK_MS = 60 * 60 * 1000;         // yarının kaydı eksikse en sık saatte bir yenilenir
const FETCH_TIMEOUT_MS = 9000;             // Diyanet'e her istek için en çok bekleme

const mem = new Map(); // KV yoksa ya da erişilemezse bellek içi yedek

// ALLOWED_ORIGIN -> izinli origin listesi (boşsa herkese açık)
function allowedList(env) {
  return String(env.ALLOWED_ORIGIN || "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    try { return new URL(x).origin; } catch (e) { return x.replace(/\/+$/, ""); }
  });
}

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
// Not: DAILY_LIVE_LIMIT=0 "sınırsız" demek değildir; 0 veya geçersiz değer varsayılan 10'a döner.
const liveLimit = (env) => num(env.DAILY_LIVE_LIMIT, 10);
const totalLimit = (env) => num(env.DAILY_TOTAL_LIMIT, 0); // 0 = toplam sınır yok (kota il bazında)
const keyFailLimit = (env) => num(env.KEY_FAIL_LIMIT, 5);
const keyFailWindowMs = (env) => num(env.KEY_FAIL_WINDOW_MIN, 10) * 60 * 1000;

async function cget(env, key) {
  if (env.CACHE) { try { const v = await env.CACHE.get(key, "json"); if (v !== null && v !== undefined) return v; } catch (e) {} }
  const m = mem.get(key);
  return m && m.exp > Date.now() ? m.v : null;
}
let memWrites = 0;
async function cset(env, key, val, ttl) {
  mem.set(key, { v: val, exp: Date.now() + ttl * 1000 });
  // Süresi dolan yedek kayıtları her 64 yazımda bir temizle (mem sınırsız büyümesin)
  if ((++memWrites & 63) === 0) {
    const now = Date.now();
    for (const [k, m] of mem) if (m.exp <= now) mem.delete(k);
  }
  if (env.CACHE) { try { await env.CACHE.put(key, JSON.stringify(val), { expirationTtl: Math.max(60, ttl) }); } catch (e) {} }
}

async function cdel(env, key) {
  mem.delete(key);
  if (env.CACHE) { try { await env.CACHE.delete(key); } catch (e) {} }
}

// Zaman sınırı yanıt başlığını da gövdeyi (JSON) okumayı da kapsar; gövde takılırsa istek asılı kalmaz.
async function fetchJ(url, opts) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(url, Object.assign({}, opts, { signal: ac.signal }));
    const j = await r.json().catch((e) => { if (ac.signal.aborted) throw e; return null; });
    return { r, j };
  } catch (e) {
    throw new Error(e && e.name === "AbortError" ? "Diyanet zaman aşımı" : "Diyanet'e ulaşılamadı");
  } finally { clearTimeout(t); }
}

// Diyanet giriş adresi dokümanda /api/Auth/Login olarak geçer, ancak canlı sistemde /Auth/Login olabilir.
// Sırayla denenir; 404 dönmeyen ilk adres 30 gün hatırlanır.
const LOGIN_PATHS = ["/Auth/Login", "/api/Auth/Login"];

async function getToken(env, force) {
  if (!force) { const t = await cget(env, "token"); if (t) return t; }
  if (!env.DIYANET_EMAIL || !env.DIYANET_PASSWORD) throw new Error("Worker'da DIYANET_EMAIL / DIYANET_PASSWORD tanımlı değil");
  const pref = await cget(env, "loginpath");
  const paths = pref ? [pref].concat(LOGIN_PATHS.filter((p) => p !== pref)) : LOGIN_PATHS;
  const notFound = [];
  for (const path of paths) {
    const { r, j } = await fetchJ(BASE + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: env.DIYANET_EMAIL, password: env.DIYANET_PASSWORD })
    });
    if (r.status === 404) { notFound.push(path); continue; } // bu adres yok, diğerini dene
    if (r.ok && j && j.success && j.data && j.data.accessToken) {
      await cset(env, "loginpath", path, CITY_TTL);
      await cset(env, "token", j.data.accessToken, TOKEN_TTL);
      return j.data.accessToken;
    }
    throw new Error("Diyanet girişi başarısız (" + r.status + ")" + (j && j.message ? " - " + j.message : ""));
  }
  throw new Error("Diyanet giriş adresi bulunamadı (404: " + notFound.join(", ") + ")");
}

async function api(env, path) {
  for (let i = 0; i < 2; i++) {
    const tok = await getToken(env, i === 1);
    const { r, j } = await fetchJ(BASE + path, { headers: { Authorization: "Bearer " + tok, Accept: "application/json" } });
    if (r.status === 401 && i === 0) continue; // anahtar süresi dolmuş: bir kez yeniden giriş
    if (!r.ok || !j || j.success === false) {
      throw new Error("Diyanet API hatası: " + r.status + (j && j.message ? " " + j.message : ""));
    }
    return j.data;
  }
  throw new Error("Diyanet yetkilendirme hatası");
}

// NOT: Bu liste app.js ve kota.js içindeki IL_TR ile aynı olmalı; birini değiştirirseniz diğerlerini de güncelleyin.
const IL_TR = ["ADANA","ADIYAMAN","AFYONKARAHİSAR","AĞRI","AKSARAY","AMASYA","ANKARA","ANTALYA","ARDAHAN","ARTVİN","AYDIN","BALIKESİR","BARTIN","BATMAN","BAYBURT","BİLECİK","BİNGÖL","BİTLİS","BOLU","BURDUR","BURSA","ÇANAKKALE","ÇANKIRI","ÇORUM","DENİZLİ","DİYARBAKIR","DÜZCE","EDİRNE","ELAZIĞ","ERZİNCAN","ERZURUM","ESKİŞEHİR","GAZİANTEP","GİRESUN","GÜMÜŞHANE","HAKKARİ","HATAY","IĞDIR","ISPARTA","İSTANBUL","İZMİR","KAHRAMANMARAŞ","KARABÜK","KARAMAN","KARS","KASTAMONU","KAYSERİ","KİLİS","KIRIKKALE","KIRKLARELİ","KIRŞEHİR","KOCAELİ","KONYA","KÜTAHYA","MALATYA","MANİSA","MARDİN","MERSİN","MUĞLA","MUŞ","NEVŞEHİR","NİĞDE","ORDU","OSMANİYE","RİZE","SAKARYA","SAMSUN","ŞANLIURFA","SİİRT","SİNOP","ŞIRNAK","SİVAS","TEKİRDAĞ","TOKAT","TRABZON","TUNCELİ","UŞAK","VAN","YALOVA","YOZGAT","ZONGULDAK"];

// Türkçe harfleri sadeleştirip büyük harfe çevirir: "İstanbul", "ISTANBUL", "istanbul" -> "ISTANBUL"
const norm = (s) => String(s || "").toLocaleUpperCase("tr").trim()
  .replace(/[İIı]/g, "I").replace(/Ş/g, "S").replace(/Ğ/g, "G").replace(/Ü/g, "U").replace(/Ö/g, "O").replace(/Ç/g, "C");

// İlin merkez ilçesini bulur. İl adı kod numarasından (500-580) alınır, istemciden gelen ada güvenilmez.
// Sonuç 30 gün saklanır. Eşleşme yoksa ilk ilçeye düşülür ve X-City başlığında "fallback" yazar.
async function merkezCity(env, stateId) {
  const key = "city2:" + stateId;
  const c = await cget(env, key);
  if (c && c.id) return c;
  const ilAd = norm(IL_TR[Number(stateId) - 500] || "");
  const list = await api(env, "/api/Place/Cities/" + stateId);
  if (!Array.isArray(list) || !list.length) throw new Error("Bu il için ilçe listesi boş");
  let x = list.find((i) => norm(i.name) === ilAd), match = "exact";
  if (!x) { x = list.find((i) => norm(i.name) === "MERKEZ"); match = "merkez"; }
  if (!x) { x = list.find((i) => ilAd && norm(i.name).includes(ilAd)); match = "contains"; }
  if (!x) { x = list[0]; match = "fallback"; }
  const city = { id: String(x.id), name: norm(x.name), match };
  await cset(env, key, city, CITY_TTL);
  return city;
}

// ---- tarih yardımcıları (hepsi gg.aa.yyyy, İstanbul saati) ----
const p2 = (n) => (n < 10 ? "0" : "") + n;
function istanbulKey(offsetDays) {
  const d = new Date(Date.now() + 3 * 3600 * 1000 + (offsetDays || 0) * 86400000);
  return p2(d.getUTCDate()) + "." + p2(d.getUTCMonth() + 1) + "." + d.getUTCFullYear();
}
function dnum(key) { // "gg.aa.yyyy" -> sıralanabilir sayı
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(key || "");
  return m ? Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]) : 0;
}
function normDate(d) { // Diyanet gg.aa.yyyy ya da yyyy-aa-gg dönse de aynı biçime çevirir
  for (const c of [d.gregorianDateShort, d.gregorianDateShortIso8601, d.gregorianDateLong]) {
    if (typeof c !== "string") continue;
    let m = c.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
    if (m) return m[1] + "." + m[2] + "." + m[3];
    m = c.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + "." + m[2] + "." + m[1];
  }
  return "";
}

const okTime = (v) => typeof v === "string" && /^\d{1,2}:\d{2}/.test(v);
function toAppShape(d) {
  const date = normDate(d || {});
  if (!date || ![d.fajr, d.sunrise, d.dhuhr, d.asr, d.maghrib, d.isha].every(okTime)) return null;
  return {
    MiladiTarihKisaIso8601: date,
    HicriTarihUzun: d.hijriDateLong || "",
    Imsak: d.fajr, Gunes: d.sunrise, Ogle: d.dhuhr,
    Ikindi: d.asr, Aksam: d.maghrib, Yatsi: d.isha
  };
}

async function loadTimes(env, cityId) {
  const monthly = await api(env, "/api/PrayerTime/Monthly/" + cityId);
  if (!Array.isArray(monthly)) throw new Error("Geçersiz vakit yanıtı");
  const days = monthly.map(toAppShape).filter(Boolean);
  // Ay sonunda yarının kaydı aylıkta yoksa haftalıkla tamamla
  const tomorrow = istanbulKey(1);
  if (!days.some((d) => d.MiladiTarihKisaIso8601 === tomorrow)) {
    try {
      const w = await api(env, "/api/PrayerTime/Weekly/" + cityId);
      if (Array.isArray(w)) {
        const have = new Set(days.map((d) => d.MiladiTarihKisaIso8601));
        for (const x of w.map(toAppShape).filter(Boolean)) if (!have.has(x.MiladiTarihKisaIso8601)) days.push(x);
      }
    } catch (e) {}
  }
  if (!days.length) throw new Error("Diyanet'ten vakit gelmedi");
  return days;
}

// Yeni veriyle eski kaydın "dün ve sonrası" günlerini birleştirir (ay başında dünün kaydı kaybolmasın)
function mergeDays(oldDays, newDays) {
  const map = new Map();
  const minKey = dnum(istanbulKey(-1));
  for (const d of oldDays || []) if (dnum(d.MiladiTarihKisaIso8601) >= minKey) map.set(d.MiladiTarihKisaIso8601, d);
  for (const d of newDays) map.set(d.MiladiTarihKisaIso8601, d);
  return Array.from(map.values()).sort((a, b) => dnum(a.MiladiTarihKisaIso8601) - dnum(b.MiladiTarihKisaIso8601));
}

// Son hata sebebini saklar ve başlığa koyar: uygulama "neden taze veri gelmedi" sorusunu gösterebilsin
async function noteError(env, stateId, msg) {
  await cset(env, "lasterr:" + stateId, { t: Date.now(), msg: String(msg).slice(0, 160) }, 24 * 60 * 60);
}
const errHdr = (msg) => ({ "X-Error": encodeURIComponent(String(msg || "").slice(0, 120)) });

// Diyanet kota yanıtından kişisel olabilecek alanları (e-posta, kullanıcı, şifre, anahtar) ayıklar
function stripSecrets(v) {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v)) if (!/mail|user|pass|token|phone/i.test(k)) o[k] = stripSecrets(v[k]);
    return o;
  }
  return v;
}

// Kota verisi: Worker sayacı + Diyanet'in kendi kota sorgusu (özetlenmemiş, yalnızca gizli alanlar ayıklanmış) + son hata.
// Görünümü kota.html çizer; Worker yalnızca veriyi verir.
async function kotaData(env, url) {
  const sid = /^\d{3}$/.test(url.searchParams.get("stateId") || "") ? url.searchParams.get("stateId") : "539";
  const limit = liveLimit(env), total = totalLimit(env);
  const c = await cget(env, "city2:" + sid);
  const used = c && c.id ? (Number(await cget(env, "cnt:" + c.id + ":" + istanbulKey(0))) || 0) : 0;
  const usedAll = Number(await cget(env, "cnt:all:" + istanbulKey(0))) || 0;
  const le = await cget(env, "lasterr:" + sid);
  // Sayaç ilçe koduna aittir (Diyanet kotayı ilçe bazında sayar): İstanbul → il 539, ilçe 9541 (Merkez)
  const tr = (x) => x.charAt(0) + x.slice(1).toLocaleLowerCase("tr");

  let dq = await cget(env, "quotamy");
  if (!dq) {
    try { dq = { ok: true, obj: stripSecrets(await api(env, "/api/Quota/My")) }; }
    catch (e) { dq = { ok: false, err: String((e && e.message) || e) }; }
    await cset(env, "quotamy", dq, 120); // arka arkaya açılırsa Diyanet'e tekrar gitme
  }

  return json({
    success: true,
    surum: SURUM,
    il: { id: sid, ad: tr(IL_TR[Number(sid) - 500] || sid) },
    ilce: c && c.id ? { id: String(c.id), ad: c.match === "exact" || c.match === "merkez" ? "Merkez" : tr(c.name) } : null,
    sayac: { kullanilan: used, limit, kalan: Math.max(0, limit - used), tumIller: usedAll, toplamLimit: total || null },
    diyanet: dq.ok ? { ok: true, veri: dq.obj } : { ok: false, hata: dq.err },
    sonHata: le ? { mesaj: le.msg, zaman: le.t } : null,
  });
}

// Günlük Diyanet çekme sınırı (kota ve hesap koruması): il başına ve tüm iller toplamı.
// Doluysa sebebi döner, hak varsa "" döner ve iki sayaç da bir artar.
// Not: KV atomik değildir; eşzamanlı isteklerde sayaç 1-2 fazla artabilir.
// Bu kota koruması içindir, sert bir limit değildir; bu tolerans bilerek kabul edilmiştir.
async function takeLiveSlot(env, cityId) {
  const day = istanbulKey(0);
  const key = "cnt:" + cityId + ":" + day, allKey = "cnt:all:" + day;
  const n = Number(await cget(env, key)) || 0;
  const all = Number(await cget(env, allKey)) || 0;
  if (n >= liveLimit(env)) return "Günlük sınır doldu";
  if (totalLimit(env) && all >= totalLimit(env)) return "Günlük toplam sınır doldu";
  await cset(env, key, n + 1, 2 * 24 * 60 * 60);
  await cset(env, allKey, all + 1, 2 * 24 * 60 * 60);
  return "";
}

// Sunulan anahtarı önce Authorization: Bearer başlığından okur (URL'ye ve loglara girmez); adres çubuğundan denemek için ?key= de çalışır.
function presentedKey(request, url) {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") || "");
  return m ? m[1].trim() : (url.searchParams.get("key") || "");
}

function keyOk(request, url, env) {
  if (!env.KOTA_KEY) return true;
  return safeEq(presentedKey(request, url), env.KOTA_KEY);
}

// Deneme sayacı için istemci kimliği. IPv6'da aynı /64 bloğu tek adres sayılır (blok içinde adres değiştirerek sınırı aşmak zorlaşır).
function clientId(request) {
  const ip = (request.headers.get("CF-Connecting-IP") || "").trim().toLowerCase();
  if (!ip) return "bilinmiyor";
  if (!ip.includes(":") || ip.includes(".")) return ip; // IPv4 (ya da IPv4 eşlemeli)
  const [bas, son] = ip.split("::");
  const b = bas ? bas.split(":") : [];
  const s = son ? son.split(":") : [];
  const tam = ip.includes("::") ? b.concat(Array(Math.max(0, 8 - b.length - s.length)).fill("0"), s) : b;
  return tam.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
}

// Yanlış şifre denemesi sınırı (kaba kuvvet koruması). Yalnızca KOTA_KEY tanımlıyken ve istek kota sayfasına ya da bir anahtar sunuyorsa devreye girer;
// anahtarsız vakit istekleri hiç etkilenmez. Kilit sürerken doğru şifre de kabul edilmez (yoksa saldırgan kilit sırasında denemeye devam eder).
// Sayaç aynı KV/bellek yedeğini kullanır; KV atomik olmadığından eşzamanlı denemelerde birkaç fazla deneme geçebilir (yaklaşık sınır).
// Kilitliyse kalan saniyeyi, değilse 0 döner.
async function keyAttemptGate(request, url, env) {
  if (!env.KOTA_KEY) return 0;
  const sunulan = presentedKey(request, url);
  if (url.searchParams.get("kota") !== "1" && !sunulan) return 0;
  const key = "kfail:" + clientId(request), now = Date.now();
  const rec = await cget(env, key);
  const aktif = rec && rec.until > now ? rec : null;
  if (aktif && aktif.n >= keyFailLimit(env)) return Math.ceil((aktif.until - now) / 1000);
  if (!sunulan) return 0; // anahtar sunulmadı (ilk ziyaret): deneme sayılmaz
  if (keyOk(request, url, env)) { if (aktif) await cdel(env, key); return 0; }
  const yeni = aktif ? { n: aktif.n + 1, until: aktif.until } : { n: 1, until: now + keyFailWindowMs(env) };
  await cset(env, key, yeni, Math.ceil((yeni.until - now) / 1000));
  return 0;
}

// Sabit süreli karşılaştırma: yanıt süresinden anahtar tahmin edilemesin.
function safeEq(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0, n = Math.max(a.length, b.length); i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Expose-Headers": "X-Source, X-Cached-At, X-City, X-Error",
      "Cache-Control": "no-store"
    }, extra || {})
  });
}

export default {
  // CORS başlıkları her yanıta burada, isteğin kendi origin'ine göre eklenir.
  // (Ortak bir değişkende tutulursa aynı anda gelen iki istek birbirinin değerini ezebilir.)
  async fetch(request, env) {
    const allowed = allowedList(env);
    const reqOrigin = request.headers.get("Origin") || "";
    const origin = allowed.length ? (allowed.includes(reqOrigin) ? reqOrigin : allowed[0]) : "*";
    let res;
    try { res = await handle(request, env, allowed, reqOrigin); }
    catch (e) { res = json({ success: false, message: String((e && e.message) || e) }, 500); } // Cloudflare'in kendi hata sayfası yerine okunur JSON
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Vary", "Origin");
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }
};

async function handle(request, env, allowed, reqOrigin) {
  if (allowed.length && reqOrigin && !allowed.includes(reqOrigin)) {
    // izinli olmayan bir siteden gelen tarayıcı isteği: Diyanet'e hiç gidilmez, kota harcanmaz
    return json({ success: false, message: "Bu siteden erişime izin verilmiyor" }, 403);
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Authorization", "Access-Control-Max-Age": "86400" } });
  }
  if (request.method !== "GET") return json({ success: false, message: "Yalnızca GET" }, 405);

  const url = new URL(request.url);

  const kilit = await keyAttemptGate(request, url, env);
  if (kilit) {
    return json({ success: false, message: "Çok fazla yanlış şifre denemesi. " + Math.ceil(kilit / 60) + " dakika sonra tekrar deneyin" }, 429, { "Retry-After": String(kilit) });
  }

  if (url.searchParams.get("kota") === "1") {
    if (!keyOk(request, url, env)) return json({ success: false, message: "Bu sayfa için anahtar gerekli" }, 403);
    try { return await kotaData(env, url); }
    catch (e) { return json({ success: false, message: String((e && e.message) || e) }, 502); }
  }

  if (url.searchParams.get("status") === "1") { // yalnızca evet/hayır ve sayaç bilgisi verir, gizli bilgi göstermez
    // KOTA_KEY tanımlıysa ayrıntılar anahtarsız gösterilmez; herkese yalnızca "ayakta mı + sürüm" döner.
    if (!keyOk(request, url, env)) return json({ success: true, surum: SURUM });
    const out = {
      success: true, surum: SURUM,
      kv_bagli: !!env.CACHE,
      giris_bilgisi_tanimli: !!(env.DIYANET_EMAIL && env.DIYANET_PASSWORD),
      izinli_site: allowed.length ? allowed.join(", ") : "*",
      origin_zorunlu: allowed.length > 0,
      nocache_dk: num(env.NOCACHE_MIN_MINUTES, 0),
      gunluk_limit: liveLimit(env),
      gunluk_toplam_limit: totalLimit(env) || "yok",
      yanlis_sifre_limit: keyFailLimit(env),
      yanlis_sifre_kilit_dk: keyFailWindowMs(env) / 60000,
      bugun_toplam_cekim: Number(await cget(env, "cnt:all:" + istanbulKey(0))) || 0
    };
    const sid = url.searchParams.get("stateId");
    if (sid && /^\d{3}$/.test(sid)) { // o il için bugün Diyanet'e kaç kez gidildi
      const c = await cget(env, "city2:" + sid);
      out.ilce = c && c.id ? c.id + " " + c.name + " (" + c.match + ")" : "henüz seçilmedi (önce bir vakit isteği yapın)";
      out.bugun_cekim = c && c.id ? (Number(await cget(env, "cnt:" + c.id + ":" + istanbulKey(0))) || 0) : 0;
      out.kalan = Math.max(0, out.gunluk_limit - out.bugun_cekim);
      const le = await cget(env, "lasterr:" + sid);
      out.son_hata = le ? { zaman: new Date(le.t + 3 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16), mesaj: le.msg } : "yok";
    }
    return json(out);
  }

  // Vakit istekleri yalnızca izinli siteden (tarayıcı "Origin" başlığıyla) gelebilir. ALLOWED_ORIGIN tanımlıysa
  // Origin'siz istekler (adres çubuğu, curl, bot) Diyanet'e hiç gitmeden reddedilir, kota harcanmaz.
  // Uygulama ve APK her zaman Origin gönderir. status ve kota sayfaları bu kuraldan muaftır (yukarıda döner).
  // Sahibi gerekirse &key=<KOTA_KEY> ekleyerek veri adresini adres çubuğundan da deneyebilir.
  if (allowed.length && !reqOrigin && !(env.KOTA_KEY && keyOk(request, url, env))) {
    return json({ success: false, message: "Bu adres yalnızca uygulama içinden kullanılabilir" }, 403);
  }

  const stateId = url.searchParams.get("stateId") || "";
  const nocache = ["1", "true"].includes((url.searchParams.get("nocache") || "").toLowerCase());
  if (!/^\d{3}$/.test(stateId) || Number(stateId) < 500 || Number(stateId) > 580) {
    return json({ success: false, message: "stateId 500-580 arasında olmalı" }, 400);
  }

  try {
    const failKey = "fail:" + stateId;
    const failed = await cget(env, failKey);

    // İl eşleşmesi henüz kayıtlı değilken Diyanet bekleme süresindeyse, her istekte yeniden giriş/ilçe sorgusu yapılmaz
    // (bekleme kontrolü normalde il eşleşmesinden sonra gelir; kesintide Diyanet'e boş yere gidilmesin).
    if (failed && !nocache && !(await cget(env, "city2:" + stateId))) {
      return json({ success: false, message: "Diyanet geçici olarak yanıt vermiyor, biraz sonra tekrar deneyin" }, 502);
    }

    let city, cityId;
    try {
      city = await merkezCity(env, stateId);
      cityId = city.id;
    } catch (e) {
      await cset(env, failKey, 1, FAIL_COOLDOWN);
      await noteError(env, stateId, String((e && e.message) || e));
      throw e;
    }

    const key = "times:" + cityId;
    const cached = await cget(env, key);
    const age = cached ? Date.now() - cached.t : Infinity;
    const hasTomorrow = cached ? cached.data.some((d) => d.MiladiTarihKisaIso8601 === istanbulKey(1)) : false;
    const fresh = !!cached && age < FRESH_MS && (hasTomorrow || age < RECHECK_MS);
    const nocacheOk = nocache && (!cached || age >= num(env.NOCACHE_MIN_MINUTES, 0) * 60 * 1000);
    const cityTag = city.id + " " + city.name + " (" + city.match + ")";
    const meta = (src) => ({ "X-Source": src, "X-Cached-At": cached ? String(cached.t) : "", "X-City": cityTag });

    // 1) Taze önbellek (anlık canlı istenmediyse ya da çok sık isteniyorsa)
    if (fresh && !nocacheOk) return json(cached.data, 200, meta(nocache ? "cache-throttled" : "cache"));

    // 2) Yakın zamanda Diyanet hata verdiyse tekrar denemeden yedeği ver
    if (failed && !nocache) { // "anlık canlı" istekleri bu beklemeyi atlar (günlük sınır yine geçerli)
      const le = await cget(env, "lasterr:" + stateId);
      if (cached) return json(cached.data, 200, Object.assign(meta("stale"), errHdr(le ? le.msg : "Diyanet geçici olarak yanıt vermiyor")));
      return json({ success: false, message: "Diyanet geçici olarak yanıt vermiyor, biraz sonra tekrar deneyin" }, 502);
    }

    // 3) Günlük sınır
    const full = await takeLiveSlot(env, cityId);
    if (full) {
      if (cached) return json(cached.data, 200, Object.assign(meta("limit"), errHdr(full)));
      return json({ success: false, message: full + ": Diyanet'e bugün daha fazla istek yapılmayacak" }, 429);
    }

    // 4) Diyanet'ten taze veri
    try {
      const fresh2 = await loadTimes(env, cityId);
      const data = mergeDays(cached ? cached.data : [], fresh2);
      const t = Date.now();
      await cset(env, key, { t, data }, STALE_TTL);
      if (failed) await cdel(env, failKey); // başarılı çekim: eski hata beklemesi sıfırlanır
      return json(data, 200, { "X-Source": "live", "X-Cached-At": String(t), "X-City": cityTag });
    } catch (e) {
      const em = String((e && e.message) || e);
      await cset(env, failKey, 1, FAIL_COOLDOWN);
      await noteError(env, stateId, em);
      if (cached) return json(cached.data, 200, Object.assign(meta("stale"), errHdr(em))); // Diyanet cevap vermezse son veri
      throw e;
    }
  } catch (e) {
    return json({ success: false, message: String((e && e.message) || e) }, 502);
  }
}
