// Dosyalar arası tutarlılık ve temizlik: bir dosyayı değiştirirken diğerini unutmayı yakalar.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { oku, yukle } from "./yardimci.mjs";

const kok = new URL("../", import.meta.url);
const METIN_DOSYALARI = ["index.html", "app.js", "style.css", "sw.js", "manifest.json", "kota.html", "kota.css", "kota.js", "worker.js"];
const kimlikler = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

test("İl listesi (IL_TR) worker.js, app.js ve kota.js'te birebir aynı ve 81 il", () => {
  const al = (d) => /const IL_TR = \[([\s\S]*?)\];/.exec(oku(d))[1].replace(/\s+/g, " ").trim();
  const liste = al("worker.js");
  assert.equal(al("app.js"), liste);
  assert.equal(al("kota.js"), liste);
  const iller = [...liste.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(iller.length, 81);
  assert.equal(new Set(iller).size, 81);
  assert.equal(iller[39], "İSTANBUL");
  assert.equal(iller[6], "ANKARA"); // 506 = Ankara: sıra bozulmadan korunur
});

test("Worker adresi app.js, kota.js ve iki sayfanın CSP satırında aynıdır", () => {
  const adres = /DIYANET_PROXY = "([^"]+)"/.exec(oku("app.js"))[1];
  assert.match(adres, /^https:\/\/[^/]+$/);
  assert.equal(/const WORKER = "([^"]+)"/.exec(oku("kota.js"))[1], adres);
  assert.match(oku("index.html"), new RegExp("connect-src[^;]*" + adres.replace(/\./g, "\\.")));
  assert.match(oku("kota.html"), new RegExp("connect-src " + adres.replace(/\./g, "\\.")));
});

test("app.js'in aradığı her öğe index.html'de var (kimlik ve sınıf)", () => {
  const html = oku("index.html"), js = oku("app.js");
  const var_ = new Set(kimlikler(html));
  const aranan = new Set([...js.matchAll(/(?:getElementById|\$)\(\s*["']([\w-]+)["']\s*\)/g)].map((m) => m[1]));
  for (const id of aranan) assert.ok(var_.has(id), `index.html'de id="${id}" yok`);
  const siniflar = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
  for (const m of js.matchAll(/querySelector(?:All)?\(\s*["']([^"']+)["']\s*\)/g))
    for (const s of m[1].matchAll(/\.([\w-]+)/g)) assert.ok(siniflar.has(s[1]), `index.html'de .${s[1]} sınıfı yok (${m[1]})`);
});

test("Sabah kartındaki turuncu rozet iki camide seçeneğinde de görünür; süre etiketi 'Camide Farz Namazı Vaktinden Önce (dk):'", () => {
  const css = oku("style.css"), html = oku("index.html");
  assert.ok(!/camide-imsak/.test(css), "imsak modunda rozeti gizleyen/değiştiren kural kalmış");
  assert.ok(!/\.time-row[^{]*\{[^}]*visibility\s*:\s*hidden/.test(css), ".time-row gizleniyor");
  assert.ok(!oku("app.js").includes("camide-imsak"));
  assert.equal([...html.matchAll(/class="dk-label"[^>]*>([^<]+)</g)].map((m) => m[1]).join("|"), "Camide Farz Namazı Vaktinden Önce (dk):");
  assert.ok(/\.dk-label\s*\{[^}]*\}/.test(css) && !/\.dk-label\s*\{[^}]*nowrap/.test(css), "uzun etiket satıra sığmazsa alta geçebilmeli");
});

test("Kart kimlikleri, vakit satırları ve kaynak listesi app.js ile index.html'de uyumlu", () => {
  const html = oku("index.html"), a = yukle("app.js");
  const var_ = new Set(kimlikler(html));
  for (const id of a.json("DK_LIST.map((c) => c.id)")) assert.ok(var_.has(id), id);
  const anahtarlar = [...html.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...anahtarlar].sort(), [...a.json("GRID_KEYS")].sort());
  const secenekler = [...html.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...a.json("Object.keys(SOURCE_INFO)")].sort(), secenekler.slice().sort());
});

test("kota.js'in aradığı her öğe kota.html'de var", () => {
  const html = oku("kota.html"), js = oku("kota.js");
  const var_ = new Set(kimlikler(html));
  for (const m of js.matchAll(/(?:getElementById|\$)\(\s*["']([\w-]+)["']\s*\)/g)) assert.ok(var_.has(m[1]), `kota.html'de id="${m[1]}" yok`);
});

test("HTML sayfalarında yinelenen id yok; satır içi script, olay özniteliği ve satır içi stil yok (CSP)", () => {
  for (const d of ["index.html", "kota.html"]) {
    const html = oku(d), idler = kimlikler(html);
    assert.equal(new Set(idler).size, idler.length, d + ": yinelenen id");
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), d + ": satır içi script");
    assert.ok(!/\son[a-z]+\s*=/i.test(html), d + ": olay özniteliği");
    assert.ok(!/<style[\s>]/i.test(html) && !/\sstyle\s*=/i.test(html), d + ": satır içi stil");
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.match(html, /script-src 'self'/);
  }
});

test("index.html'in bağlandığı her dosya var; manifest ve ikonlar geçerli", () => {
  const html = oku("index.html");
  for (const m of html.matchAll(/(?:href|src)="([^"#:]+\.(?:css|js|json|png|html))"/g)) assert.ok(existsSync(new URL(m[1], kok)), m[1] + " yok");
  const manifest = JSON.parse(oku("manifest.json"));
  assert.ok(existsSync(new URL(manifest.start_url, kok)));
  const boyut = (d) => { const b = readFileSync(new URL(d, kok)); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), renk: b[25] }; };
  for (const ikon of manifest.icons) {
    const [w, h] = ikon.sizes.split("x").map(Number);
    const b = boyut(ikon.src);
    assert.deepEqual([b.w, b.h], [w, h], ikon.src + " boyutu manifesttekiyle uyuşmuyor");
    if (ikon.purpose === "maskable") assert.equal(b.renk, 2, ikon.src + ": maskable ikon saydam olmamalı (RGB)");
  }
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));
});

test("Service worker önbellek kullanmaz (bilinçli karar) ve app.js tarafından kaydedilir", () => {
  const sw = oku("sw.js");
  assert.ok(!/caches\s*\.\s*(open|put|add|addAll|match)/.test(sw), "sw.js önbelleğe yazıyor/okuyor");
  assert.match(oku("app.js"), /serviceWorker\.register\("sw\.js"/);
});

test("Temizlik: hata ayıklama kodu, tab, satır sonu boşluğu, CRLF, çift boş satır yok; dosyalar yeni satırla biter", () => {
  for (const d of METIN_DOSYALARI) {
    const t = oku(d);
    assert.ok(!/\t/.test(t), d + ": tab karakteri");
    assert.ok(!/[ \t]+\n/.test(t), d + ": satır sonunda boşluk");
    assert.ok(!t.includes("\r"), d + ": CRLF");
    assert.ok(!/\n\n\n/.test(t), d + ": üst üste boş satırlar");
    assert.ok(t.endsWith("\n"), d + ": sonda yeni satır yok");
    if (d.endsWith(".js")) {
      assert.ok(!/\bconsole\.log\(/.test(t), d + ": console.log");
      assert.ok(!/\bdebugger\b/.test(t), d + ": debugger");
    }
  }
});

test("Depoda beklenmeyen (kullanılmayan) dosya yok", () => {
  const beklenen = new Set([...METIN_DOSYALARI, "192.png", "512.png", "maskable-192.png", "maskable-512.png", "tests", ".github", ".git", ".gitignore", "README.md", "package.json", "node_modules"]);
  for (const ad of readdirSync(kok)) assert.ok(beklenen.has(ad), ad + " depoda ne işe yarıyor?");
});
