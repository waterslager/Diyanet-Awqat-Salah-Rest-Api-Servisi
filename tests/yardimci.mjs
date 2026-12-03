// Test yardımcıları: tarayıcı olmadan app.js / kota.js'i, Cloudflare olmadan worker.js'i çalıştırır.
// Uygulama dosyalarına hiçbir şey eklenmez; hepsi olduğu gibi okunur.
import vm from "node:vm";
import { readFileSync } from "node:fs";

export const oku = (ad) => readFileSync(new URL("../" + ad, import.meta.url), "utf8");

// ---------- sahte sayfa öğesi ----------
class Oge {
  constructor(ad) {
    Object.assign(this, {
      ad, textContent: "", value: "", className: "", hidden: false, disabled: false, title: "", max: "", content: "",
      type: "text", checked: false, dataset: {}, options: [], selectedIndex: 0, children: [], scrollWidth: 0, clientWidth: 0,
      firstChild: null, parentElement: null, style: { setProperty() {}, removeProperty() {} }
    });
    this.siniflar = new Set();
    this.dinle = {};
    this.nitelikler = {};
    this.alt = new Map();
    this.classList = {
      add: (...c) => c.forEach((x) => this.siniflar.add(x)),
      remove: (...c) => c.forEach((x) => this.siniflar.delete(x)),
      toggle: (c, zorla) => {
        const ac = zorla === undefined ? !this.siniflar.has(c) : !!zorla;
        if (ac) this.siniflar.add(c); else this.siniflar.delete(c);
        return ac;
      },
      contains: (c) => this.siniflar.has(c)
    };
  }
  querySelector(s) { if (!this.alt.has(s)) this.alt.set(s, new Oge(s)); return this.alt.get(s); }
  querySelectorAll() { return []; }
  addEventListener(olay, fn) { (this.dinle[olay] = this.dinle[olay] || []).push(fn); }
  removeEventListener() {}
  setAttribute(k, v) { this.nitelikler[k] = String(v); }
  getAttribute(k) { return k in this.nitelikler ? this.nitelikler[k] : null; }
  removeAttribute(k) { delete this.nitelikler[k]; }
  appendChild(c) { this.children.push(c); return c; }
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  removeChild() {}
  focus() {}
  scrollIntoView() {}
  closest() { return new Oge("closest"); }
  dispatchEvent() { return true; }
}

// Bir öğenin (ve alt öğelerinin) görünen metni
export function metin(n) {
  if (n === null || n === undefined) return "";
  if (typeof n === "string") return n;
  return (n.textContent || "") + (n.children || []).map(metin).join("");
}

class Depo {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

const SAAT_KODU = `(() => {
  const R = Date; let n = R.now();
  globalThis.__saatAyarla = (t) => { n = t; };
  class F extends R { constructor(...a) { if (a.length) super(...a); else super(n); } static now() { return n; } }
  globalThis.Date = F;
})()`;

// dosya: "app.js" ya da "kota.js"
export function yukle(dosya, { origin = "https://waterslager.github.io", baslangic = "2026-12-03T07:00:00Z", onDepo = {} } = {}) {
  const ogeler = new Map();
  const getir = (onek, kimlik) => { const k = onek + kimlik; if (!ogeler.has(k)) ogeler.set(k, new Oge(kimlik)); return ogeler.get(k); };
  const document = {
    getElementById: (id) => getir("#", id),
    querySelector: (s) => getir("q:", s),
    querySelectorAll: () => [],
    createElement: (t) => new Oge(t),
    createDocumentFragment: () => new Oge("fragment"),
    addEventListener() {},
    head: new Oge("head"), body: new Oge("body"), documentElement: new Oge("html"),
    activeElement: null, visibilityState: "visible", referrer: ""
  };
  const kayit = { fetch: () => Promise.reject(new TypeError("ağ yok (test)")), istekler: [] };
  const ctx = {
    document, localStorage: new Depo(), sessionStorage: new Depo(),
    navigator: { userAgent: "test", platform: "test", maxTouchPoints: 0, onLine: true },
    performance: { getEntriesByType: () => [] },
    history: { length: 1 }, location: { origin, reload() {} },
    getComputedStyle: () => ({ getPropertyValue: () => "x", fontSize: "16px" }),
    matchMedia: () => ({ matches: false }),
    AbortController, URL, URLSearchParams, Event: class {},
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    addEventListener() {}, scrollTo() {}, scrollY: 0,
    fetch: (url, opts) => { kayit.istekler.push(String(url)); return kayit.fetch(url, opts); }
  };
  ctx.window = ctx;
  for (const [k, v] of Object.entries(onDepo)) ctx.localStorage.setItem(k, v);
  // index.html'deki kaynak listesi (updateSourceUI seçili seçeneğin metnini okur)
  if (dosya === "app.js") getir("#", "sourceSelect").options = [{ textContent: "Diyanet Awqat Salah (Proxy - Önbellekli)" }];
  vm.createContext(ctx);
  vm.runInContext(SAAT_KODU, ctx);
  ctx.__saatAyarla(Date.parse(baslangic));
  vm.runInContext(readFileSync(new URL("../" + dosya, import.meta.url), "utf8"), ctx, { filename: dosya });

  return {
    ctx,
    ogeler,
    ogeAl: (id) => getir("#", id),
    // bağlamın içinde ifade çalıştırır (üst düzey const/let/function adlarına erişir)
    js: (kod) => vm.runInContext(kod, ctx),
    // sonucu düz JSON olarak döndürür (Date -> ISO metin); bölgeler arası karşılaştırma sorunu olmaz
    json: (kod) => {
      const s = vm.runInContext(`JSON.stringify(${kod})`, ctx);
      return s === undefined ? undefined : JSON.parse(s);
    },
    saat: (iso) => ctx.__saatAyarla(Date.parse(iso)),
    // bir öğeye bağlı olay dinleyicilerini çalıştırır (ör. tetikle("keyForm", "submit"))
    tetikle: (id, olay, ev = { preventDefault() {}, currentTarget: getir("#", id) }) =>
      Promise.all((getir("#", id).dinle[olay] || []).map((fn) => fn(ev))),
    depo: ctx.localStorage,
    fetchAyarla: (fn) => { kayit.fetch = fn; },
    istekler: kayit.istekler
  };
}

// fetch cevabı taklidi
export function yanit(govde, { durum = 200, basliklar = {} } = {}) {
  return {
    ok: durum >= 200 && durum < 300, status: durum,
    headers: { get: (k) => (k in basliklar ? basliklar[k] : null) },
    json: async () => govde
  };
}

// ---------- Worker için: sahte saat, sahte KV, sahte Diyanet ----------
let sira = 0;
const gercekNow = Date.now;
export function saatiAyarla(iso) { const t = Date.parse(iso); Date.now = () => t; }
export function saatiGeriAl() { Date.now = gercekNow; }
export function saatiIlerlet(ms) { const t = Date.now() + ms; Date.now = () => t; }

const p2 = (n) => String(n).padStart(2, "0");
// Şu anki İstanbul gününden ofset kadar sonraki gün: "gg.aa.yyyy"
export function gunMetni(ofset = 0) {
  const d = new Date(Date.now() + 3 * 3600e3 + ofset * 864e5);
  return p2(d.getUTCDate()) + "." + p2(d.getUTCMonth() + 1) + "." + d.getUTCFullYear();
}
export const gunSatiri = (ofset, ek = {}) => ({
  gregorianDateShort: gunMetni(ofset), fajr: "05:00", sunrise: "06:30", dhuhr: "12:00",
  asr: "15:00", maghrib: "18:00", isha: "19:30", hijriDateLong: "1 Muharrem 1448", ...ek
});

export function sahteKV() {
  const m = new Map();
  return {
    m,
    async get(k) { const v = m.get(k); if (!v || (v.son && v.son <= Date.now())) return null; return JSON.parse(v.d); },
    async put(k, d, o) { m.set(k, { d, son: o && o.expirationTtl ? Date.now() + o.expirationTtl * 1000 : 0 }); },
    async delete(k) { m.delete(k); }
  };
}

// Diyanet taklidi. ayar: { kesinti, login404, aylik, haftalik, kota401Bir }
export function sahteDiyanet(ayar = {}) {
  const d = { cagrilar: [], ayar, login: 0 };
  let bir401 = !!ayar.monthly401Bir;
  const ok = (veri) => new Response(JSON.stringify({ success: true, data: veri }), { status: 200 });
  globalThis.fetch = async (url) => {
    const u = String(url).replace("https://awqatsalah.diyanet.gov.tr", "");
    d.cagrilar.push(u);
    if (d.ayar.kesinti) throw new TypeError("ağ yok (test)");
    if (u === "/Auth/Login" && d.ayar.login404) return new Response("{}", { status: 404 });
    if (u === "/Auth/Login" || u === "/api/Auth/Login") { d.login++; return ok({ accessToken: "TOKEN" + d.login }); }
    const il = /\/api\/Place\/Cities\/(\d+)/.exec(u);
    if (il) return ok(il[1] === "539" ? [{ id: 9541, name: "İSTANBUL" }, { id: 9542, name: "ÜSKÜDAR" }] : [{ id: 9000 + Number(il[1]) - 500, name: "MERKEZ" }]);
    if (u.startsWith("/api/PrayerTime/Monthly/")) {
      if (bir401) { bir401 = false; return new Response("{}", { status: 401 }); }
      return ok((d.ayar.aylik || [0, 1, 2]).map((o) => (typeof o === "object" ? o : gunSatiri(o))));
    }
    if (u.startsWith("/api/PrayerTime/Weekly/")) return ok((d.ayar.haftalik || []).map((o) => gunSatiri(o)));
    if (u === "/api/Quota/My") return ok({
      email: "gizli@posta.com", userName: "gizliKullanici", password: "gizliSifre", role: "Admin",
      daily: [{ resultName: "PrayerTime", benefit: 10, totalUsed: 1 }]
    });
    return new Response("{}", { status: 404 });
  };
  return d;
}

// Her çağrıda temiz bir Worker örneği (kendi bellek önbelleğiyle) ve ortam döndürür
export async function yeniWorker(envEk = {}, { kvYok = false } = {}) {
  const kaynak = "// ornek " + (++sira) + "\n" + oku("worker.js");
  const mod = await import("data:text/javascript;base64," + Buffer.from(kaynak).toString("base64"));
  const kv = sahteKV();
  const env = { DIYANET_EMAIL: "e@x.y", DIYANET_PASSWORD: "p", ALLOWED_ORIGIN: "https://izinli.github.io", ...envEk };
  if (!kvYok) env.CACHE = kv;
  const origin = "https://izinli.github.io";
  const istek = (qs, { baslik = {}, yontem = "GET", originGonder = true } = {}) =>
    mod.default.fetch(new Request("https://w.dev/?" + qs, {
      method: yontem, headers: { ...(originGonder ? { Origin: origin } : {}), ...baslik }
    }), env);
  return { istek, env, kv, origin };
}
