"use strict";

const $ = (s) => document.querySelector(s);
const azHareket = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const kacis = (m) => String(m ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const paraBicimi = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const para = (d) => paraBicimi.format(Number(d) || 0) + " TL";
const NIHAI_TUKETICI = "11111111111";

const durum = {
  sekme: "siparisler",
  siparisler: [], bekleyenler: [], iadeler: [], kesilenler: null,
  gizliler: false, gizliToplam: 0,
  secili: new Set(), acik: null, acikBelge: null, teslim: null, iadeAcik: false,
  duzeltmeler: {}, duzenleniyor: false,
  ay: "", satici: {}, ilkYukleme: true, sonYenileme: 0,
};

// ─── sunucu ──────────────────────────────────────────────────────

async function cagir(yol, govde) {
  let cevap;
  try {
    cevap = await fetch(yol, govde === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(govde),
    });
  } catch { throw new Error("Uygulama yanıt vermiyor. Kapatıp yeniden aç."); }
  const veri = await cevap.json().catch(() => ({}));
  if (!cevap.ok) throw new Error(typeof veri.detail === "string" ? veri.detail : "İşlem tamamlanamadı. Yeniden dene.");
  return veri;
}

/** Uzun listeyi parça parça gönderir; her parçadan sonra ilerlemeyi bildirir. */
async function parcaParca(yol, idler, sayac, ilerleme) {
  let tamam = 0;
  const hatalar = [];
  for (let i = 0; i < idler.length; i += 5) {
    const veri = await cagir(yol, { siparis_idler: idler.slice(i, i + 5) });
    tamam += veri[sayac] || 0;
    hatalar.push(...(veri.hatalar || []));
    ilerleme(Math.min(i + 5, idler.length), idler.length);
  }
  return { tamam, hatalar };
}

// ─── mesaj ve onay ───────────────────────────────────────────────

function mesaj(metin, tur = "") {
  const kutu = document.createElement("div");
  kutu.className = "mesaj " + ({ uyari: "uyari-m", hata: "hata" }[tur] || "");
  kutu.innerHTML = `<span>${kacis(metin)}</span><button aria-label="Kapat">×</button>`;
  const kapat = () => {
    kutu.classList.add("gidiyor");
    setTimeout(() => kutu.remove(), azHareket() ? 0 : 200);
  };
  kutu.lastChild.onclick = kapat;
  $("#mesajlar").append(kutu);
  if (tur !== "hata") setTimeout(kapat, tur ? 14000 : 6000);
}
const hatalariTemizle = () => document.querySelectorAll(".mesaj.hata, .mesaj.uyari-m").forEach((k) => k.remove());

function onay(baslik, metin, evet) {
  const pencere = $("#onay");
  $("#onay-baslik").textContent = baslik;
  $("#onay-metin").textContent = metin;
  $("#onay-evet").textContent = evet;
  pencere.returnValue = "";
  pencere.showModal();
  return new Promise((coz) => {
    $("#onay-evet").onclick = () => pencere.close("evet");
    $("#onay-hayir").onclick = () => pencere.close("");
    pencere.onclose = () => coz(pencere.returnValue === "evet");
  });
}

/** Tutarı eski değerden yenisine akıtır. */
function akit(el, hedef) {
  const bas = el._deger ?? 0;
  el._deger = hedef;
  cancelAnimationFrame(el._kare);
  clearTimeout(el._emniyet);
  if (azHareket() || bas === hedef) { el.textContent = para(hedef); return; }
  const t0 = performance.now();
  // Pencere arka plandayken kareler durabiliyor; son değer yine de yazılsın.
  el._emniyet = setTimeout(() => { el.textContent = para(hedef); }, 450);
  const adim = (t) => {
    const o = Math.min(1, Math.max(0, (t - t0) / 320));
    el.textContent = para(bas + (hedef - bas) * (1 - (1 - o) ** 3));
    if (o < 1) el._kare = requestAnimationFrame(adim); else clearTimeout(el._emniyet);
  };
  el._kare = requestAnimationFrame(adim);
}

// ─── siparişin durumu ────────────────────────────────────────────

const alici = (f) => ({ ...f.alici, ...(durum.duzeltmeler[f.siparis_id] || {}) });
const aliciAdi = (a) => (a.unvan || `${a.ad || ""} ${a.soyad || ""}`).trim();

/** Sunucudaki Fatura.eksikler ile aynı kural; düzeltmeler anında yansısın diye burada da var. */
function eksikler(f) {
  const a = alici(f), bos = (x) => !String(x || "").trim(), e = [];
  if (bos(a.unvan) && bos((a.ad || "") + (a.soyad || ""))) e.push("ad soyad");
  if (bos(a.adres)) e.push("adres");
  if (bos(a.sehir)) e.push("şehir");
  if (!bos(a.unvan)) {
    const no = String(a.vkn_tckn || "").trim();
    if (!/^\d{10,11}$/.test(no) || no === NIHAI_TUKETICI) e.push("vergi numarası");
    if (bos(a.vergi_dairesi)) e.push("vergi dairesi");
  }
  return e;
}
// Kuruşluk yuvarlama farkı olağan; üstü tutar üzerinden iade gibi bir şeydir.
const tutarTutmuyor = (f) => Math.abs(parseFloat(f.sapma)) > 0.05;
const kalemsiz = (f) => !f.kalemler.length || !(parseFloat(f.toplam) > 0);
function grubu(f) {
  if (f.gizli) return "gizli";
  if (eksikler(f).length || tutarTutmuyor(f) || kalemsiz(f)) return "bak";
  return f.internet.kargo_tarihi ? "hazir" : "yolda";
}
const GRUPLAR = [
  ["bak", "Önce bir bak", "Eksik ya da tutmayan bilgi var"],
  ["hazir", "Kesilmeye hazır", "Kargolandı"],
  ["yolda", "Henüz kargolanmadı", ""],
  ["gizli", "Gizlenenler", ""],
];
const kesilebilir = (f) => !f.gizli && !eksikler(f).length && !kalemsiz(f);
const aramayaUyar = (metin, ara) => !ara || metin.toLocaleLowerCase("tr").includes(ara);

// ─── siparişler ──────────────────────────────────────────────────

function mesgul(evet) {
  durum.yenileniyor = evet;
  $("#yenile").disabled = evet;
  $("#akis").classList.toggle("acik", evet);
}

async function yenile() {
  if (durum.yenileniyor) return;
  mesgul(true);
  hatalariTemizle();
  $("#eszaman").textContent = "Siparişler geliyor…";
  if (durum.ilkYukleme) $("#liste-siparis").innerHTML = '<div class="iskelet"></div>'.repeat(6);
  try {
    const [veri] = await Promise.all([
      cagir("/api/siparisler?tetikleyici=paid" + (durum.gizliler ? "&gizliler=true" : "")),
      bekleyenleriYukle(),
      iadeleriYukle(),
    ]);
    siparisleriAl(veri);
  } catch (h) {
    $("#eszaman").textContent = "Güncellenemedi";
    mesaj(h.message, "hata");
    if (durum.ilkYukleme) {
      $("#liste-siparis").innerHTML = '<div class="bos"><strong>Siparişler alınamadı</strong>Bağlantını kontrol edip Yenile\'ye bas.</div>';
    }
    mesgul(false);
    return;
  }
  mesgul(false);
  siparisleriCiz();
  if (durum.sekme === "siparisler" && !durum.duzenleniyor) masayiCiz();
}

function siparisleriAl(veri) {
  const eskiler = new Set(durum.siparisler.map((f) => f.siparis_id));
  // Dosyası hazırlanmışlar listede değil, "yüklenmeyi bekliyor" kutusunda durur.
  durum.siparisler = veri.faturalar.filter((f) => f.durum !== "xml_uretildi");
  durum.gizliToplam = veri.gizli_toplam;
  const simdikiler = new Set(durum.siparisler.map((f) => f.siparis_id));
  durum.secili.forEach((id) => { if (!simdikiler.has(id)) durum.secili.delete(id); });
  // Kendiliğinden yalnızca yeni gelen hazır siparişler seçilir; elle kaldırılan seçim geri gelmez.
  durum.siparisler.forEach((f) => {
    if (!eskiler.has(f.siparis_id) && grubu(f) === "hazir") durum.secili.add(f.siparis_id);
  });
  if (veri.sinir_doldu) mesaj(`Son ${veri.sinir} sipariş gösteriliyor. Bunları bitirince eskiler gelecek.`, "uyari");
  durum.sonYenileme = Date.now();
  durum.ilkYukleme = false;
  $("#eszaman").textContent = new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }) + " itibarıyla güncel";
  if (!simdikiler.has(durum.acik)) {
    const ilk = GRUPLAR.map(([g]) => durum.siparisler.find((f) => grubu(f) === g)).find(Boolean);
    durum.acik = ilk ? ilk.siparis_id : null;
    durum.duzenleniyor = false;
  }
}

function siparisleriCiz() {
  const ara = $("#ara-siparis").value.trim().toLocaleLowerCase("tr");
  const parcalar = [];
  for (const [grup, baslik, aciklama] of GRUPLAR) {
    const uyeler = durum.siparisler.filter((f) => grubu(f) === grup
      && aramayaUyar([f.siparis_no, aliciAdi(alici(f)), ...f.kalemler.map((k) => k.ad)].join(" "), ara));
    if (!uyeler.length) continue;
    const secilir = uyeler.filter(kesilebilir);
    const hepsi = secilir.length && secilir.every((f) => durum.secili.has(f.siparis_id));
    parcalar.push(`<div class="grup"><h2>${baslik} (${uyeler.length})</h2><small>${aciklama}</small>${
      secilir.length > 1 ? `<label><input type="checkbox" data-grup="${grup}" ${hepsi ? "checked" : ""}> Tümü</label>` : ""}</div>`);
    parcalar.push(...uyeler.map(siparisSatiri));
  }
  if (!parcalar.length) {
    parcalar.push(ara
      ? '<div class="bos"><strong>Eşleşen sipariş yok</strong>Aramayı değiştirip yeniden dene.</div>'
      : '<div class="bos"><strong>Kesilecek fatura yok</strong>Yeni siparişler burada görünecek.</div>');
  }
  if (durum.gizliToplam) {
    parcalar.push(`<div class="liste-son"><button class="sade" id="gizli-dugme">${
      durum.gizliler ? "Gizlenenleri kapat" : `Gizlenen ${durum.gizliToplam} siparişi göster`}</button></div>`);
  }
  $("#liste-siparis").innerHTML = parcalar.join("");
  const adet = durum.siparisler.filter((f) => ["hazir", "bak"].includes(grubu(f))).length;
  $("#sayac-siparis").textContent = adet;
  $("#sayac-siparis").hidden = !adet;
  secimiYaz();
}

function siparisSatiri(f) {
  const e = eksikler(f), id = kacis(f.siparis_id);
  const etiketler = [
    e.length && `<span class="etiket kotu">Eksik: ${e.join(", ")}</span>`,
    tutarTutmuyor(f) && `<span class="etiket kotu">Tahsilattan ${para(Math.abs(f.sapma))} ${f.sapma > 0 ? "fazla" : "az"}</span>`,
    kalemsiz(f) && '<span class="etiket kotu">Faturalanacak tutar yok</span>',
    f.kismi_iade && '<span class="etiket">Kısmi iade</span>',
  ].filter(Boolean).join("");
  return `<div class="satir" data-siparis="${id}" tabindex="0" aria-current="${durum.acik === f.siparis_id && !durum.teslim && !durum.iadeAcik}">
    <input type="checkbox" data-sec="${id}" aria-label="${kacis(f.siparis_no)} seç" ${durum.secili.has(f.siparis_id) && kesilebilir(f) ? "checked" : ""} ${kesilebilir(f) ? "" : "disabled"}>
    <div class="kim"><span>${kacis(f.siparis_no)}</span>${kacis(aliciAdi(alici(f)) || "İsimsiz")}</div>
    <div class="tutar">${para(f.toplam)}</div>
    <div class="ne">${kacis(f.kalemler.map((k) => (k.miktar > 1 ? k.miktar + " × " : "") + k.ad).join(", "))}</div>
    <div class="gun">${kacis(f.tarih)}</div>
    ${etiketler ? `<div class="not">${etiketler}</div>` : ""}</div>`;
}

const seciliSiparisler = () => durum.siparisler.filter((f) => durum.secili.has(f.siparis_id) && kesilebilir(f));

function secimiYaz() {
  const s = seciliSiparisler();
  $("#secim-adet").textContent = s.length ? `${s.length} sipariş seçili` : "Seçili sipariş yok";
  akit($("#secim-tutar"), s.reduce((t, f) => t + parseFloat(f.toplam), 0));
  $("#hazirla").disabled = !s.length || !!durum.hazirlaniyor;
  if (!durum.hazirlaniyor) $("#hazirla").textContent = s.length > 1 ? `${s.length} Faturayı Hazırla` : "Faturayı Hazırla";
}

function isaretle(liste, tur, id) {
  document.querySelectorAll(`${liste} .satir`).forEach((s) => s.setAttribute("aria-current", s.dataset[tur] === id));
}
function siparisiAc(id) {
  if (durum.acik === id && !durum.teslim && !durum.iadeAcik) return;
  Object.assign(durum, { acik: id, teslim: null, iadeAcik: false, duzenleniyor: false });
  isaretle("#liste-siparis", "siparis", id);
  masayiCiz(true);
}

$("#liste-siparis").addEventListener("click", (o) => {
  const t = o.target;
  if (t.id === "gizli-dugme") { durum.gizliler = !durum.gizliler; yenile(); return; }
  if (t.dataset.sec) {
    if (t.checked) durum.secili.add(t.dataset.sec); else durum.secili.delete(t.dataset.sec);
    siparisleriCiz();
    return;
  }
  if (t.dataset.grup) {
    durum.siparisler.filter((f) => grubu(f) === t.dataset.grup && kesilebilir(f)).forEach((f) => {
      if (t.checked) durum.secili.add(f.siparis_id); else durum.secili.delete(f.siparis_id);
    });
    siparisleriCiz();
    return;
  }
  const satir = t.closest("[data-siparis]");
  if (satir) siparisiAc(satir.dataset.siparis);
});
$("#ara-siparis").addEventListener("input", siparisleriCiz);
$("#fatura-tarihi").addEventListener("change", () => { if (!durum.duzenleniyor) masayiCiz(); });

// Listelerde yukarı/aşağı ok ile gezinme.
for (const [liste, tur, ac] of [["#liste-siparis", "siparis", siparisiAc], ["#liste-kesilen", "belge", belgeyiAc]]) {
  $(liste).addEventListener("keydown", (o) => {
    if (!o.target.classList.contains("satir")) return;
    if (o.key === "Enter") { ac(o.target.dataset[tur]); return; }
    if (o.key !== "ArrowDown" && o.key !== "ArrowUp") return;
    o.preventDefault();
    const satirlar = [...document.querySelectorAll(`${liste} .satir`)];
    const komsu = satirlar[satirlar.indexOf(o.target) + (o.key === "ArrowDown" ? 1 : -1)];
    if (komsu) { komsu.focus(); ac(komsu.dataset[tur]); }
  });
}

// ─── fatura kâğıdı ───────────────────────────────────────────────

const isoTr = (iso) => iso ? iso.slice(0, 10).split("-").reverse().join("/") : "";
const bugunTr = () => {
  const t = new Date();
  return [t.getDate(), t.getMonth() + 1, t.getFullYear()].map((x) => String(x).padStart(2, "0")).join("/");
};
const ODEME = {
  "KREDIKARTI/BANKAKARTI": "Kredi kartı / banka kartı", "EFT/HAVALE": "EFT / havale", KAPIDAODEME: "Kapıda ödeme", DIGER: "Diğer",
};
const EKSIK_ALAN = {
  ad: "ad soyad", soyad: "ad soyad", adres: "adres", sehir: "şehir", vkn_tckn: "vergi numarası", vergi_dairesi: "vergi dairesi",
};
const FORM = [
  ["ad", "Ad"], ["soyad", "Soyad"], ["unvan", "Şirket ünvanı (şirketse)", 1], ["vkn_tckn", "TCKN / VKN"], ["vergi_dairesi", "Vergi dairesi"],
  ["adres", "Adres", 1], ["ilce", "İlçe"], ["sehir", "Şehir"], ["posta_kodu", "Posta kodu"], ["telefon", "Telefon"], ["eposta", "E-posta", 1],
];

function aliciBlogu(a, e) {
  const deger = (metin, ad) => String(metin || "").trim() ? kacis(metin)
    : (e.includes(ad) ? `<span class="eksik">${ad} eksik</span>` : "");
  const satirlar = [
    `<strong>${deger(aliciAdi(a), "ad soyad")}</strong>`,
    deger(a.adres, "adres"),
    [kacis([a.posta_kodu, a.ilce].filter(Boolean).join(" ")), deger(a.sehir, "şehir")].filter(Boolean).join(a.ilce ? " / " : " "),
    a.eposta && `E-posta: ${kacis(a.eposta)}`,
    a.telefon && `Telefon: ${kacis(a.telefon)}`,
    a.unvan && `Vergi dairesi: ${e.includes("vergi dairesi") ? '<span class="eksik">eksik</span>' : kacis(a.vergi_dairesi)}`,
    a.unvan
      ? `VKN / TCKN: ${e.includes("vergi numarası") ? '<span class="eksik">eksik</span>' : kacis(a.vkn_tckn)}`
      : `TCKN: ${kacis(a.vkn_tckn)}`,
  ];
  return `<span class="baslik">Sayın</span><br>${satirlar.filter(Boolean).join("<br>")}`;
}

function aliciFormu(a, e) {
  return `<form class="duzen" id="alici-formu">${FORM.map(([ad, baslik, genis]) => `
    <div class="${genis ? "genis" : ""}"><label for="f-${ad}">${baslik}</label>
    <input id="f-${ad}" name="${ad}" value="${kacis(a[ad])}" class="${e.includes(EKSIK_ALAN[ad]) ? "bosalan" : ""}"></div>`).join("")}
    <button>Tamam</button></form>`;
}

// Müşteri ürünü geri gönderirken doldurup imzalar; gider pusulası yerine geçer.
const IADE_BOLUMU = `<div class="iade-bolumu"><p><b>İade bölümü.</b> İade ederken doldurup imzala ve ürünle birlikte gönder.</p>
  <table><thead><tr><th>İade edilen ürün</th><th>Miktar</th><th>Birim fiyat</th><th>Tutar</th></tr></thead>
    <tbody><tr><td></td><td></td><td></td><td></td></tr></tbody></table>
  <table><tbody><tr><td>İade edenin adı soyadı:</td><td>Adresi:</td><td>İmzası:</td></tr></tbody></table></div>`;

function kagit(f, { faturaNo = "", tarih = f.tarih, damga = null, ettn = "", dipnot = "", canli = false } = {}) {
  const s = durum.satici, a = canli ? alici(f) : f.alici, e = canli ? eksikler(f) : [], i = f.internet || {};
  const sirket = (s.unvan || `${s.ad || ""} ${s.soyad || ""}`).trim();
  const saticiSatirlari = [
    `<strong>${kacis(sirket || "Fatura bilgilerin eksik")}</strong>`,
    kacis([s.mahalle, s.bina_no && "No: " + s.bina_no, s.kapi_no && "D: " + s.kapi_no].filter(Boolean).join(" ")),
    kacis([s.posta_kodu, [s.ilce, s.il].filter(Boolean).join(" / ")].filter(Boolean).join(" ")),
    `Vergi dairesi: ${kacis(s.vergi_dairesi)}`, `TCKN / VKN: ${kacis(s.tckn)}`,
  ];
  const kdvler = {};
  f.kalemler.forEach((k) => { const o = k.kdv_orani ?? 20; kdvler[o] = (kdvler[o] || 0) + parseFloat(k.kdv); });
  const internet = [
    ["İnternet sitesi", i.site],
    ["Ödeme", [i.odeme_tarihi, ODEME[i.odeme_tipi] || i.odeme_tipi].filter(Boolean).join(", ")],
    ["Kargo tarihi", i.kargo_tarihi],
    ["Kargo firması", [i.kargo_unvan, i.kargo_vkn && `VKN ${i.kargo_vkn}`].filter(Boolean).join(", ")],
  ].filter(([, d]) => d);
  return `<article class="kagit">
    ${damga ? `<div class="damga ${damga.yeni ? "yeni" : ""}">${damga.metin}</div>` : ""}
    <div class="kagit-ust"><div>${saticiSatirlari.filter(Boolean).join("<br>")}</div><h2>e-Arşiv Fatura</h2></div>
    <div class="kunye">
      <div class="alici">${canli && durum.duzenleniyor ? aliciFormu(a, e) : aliciBlogu(a, e)}</div>
      <dl><dt>Fatura no</dt><dd>${faturaNo ? kacis(faturaNo) : "Hazırlanınca verilir"}</dd>
        <dt>Fatura tarihi</dt><dd>${kacis(tarih)}</dd>
        <dt>Sipariş no</dt><dd>${kacis(f.siparis_no.replace("#", ""))}</dd></dl>
    </div>
    <table><thead><tr><th>Ürün</th><th class="s">Miktar</th><th class="s">Birim fiyat</th><th class="s">KDV</th><th class="s">Tutar</th></tr></thead>
      <tbody>${f.kalemler.map((k) => `<tr><td>${kacis(k.ad)}</td><td class="s">${k.miktar} adet</td><td class="s">${para(k.birim_fiyat)}</td>
        <td class="s">${para(k.kdv)}</td><td class="s">${para(k.matrah)}</td></tr>`).join("")}</tbody></table>
    <div class="toplamlar"><div><span>Ara toplam</span><span>${para(f.matrah)}</span></div>
      ${Object.entries(kdvler).map(([o, t]) => `<div><span>KDV (%${o})</span><span>${para(t)}</span></div>`).join("")}
      <div class="son"><span>Ödenecek</span><span>${para(f.toplam)}</span></div></div>
    ${internet.length ? `<div class="notlar">Bu satış internet üzerinden yapılmıştır.
      <dl>${internet.map(([b, d]) => `<dt>${b}</dt><dd>${kacis(d)}</dd>`).join("")}</dl></div>` : ""}
    ${canli ? "" : IADE_BOLUMU}
    <div class="dipnot">${ettn ? `ETTN: ${kacis(ettn)}<br>` : ""}${kacis(dipnot)}</div></article>`;
}

function masayaKoy(html, animasyon) {
  const yuzey = $("#yuzey");
  yuzey.innerHTML = html;
  if (!animasyon) return;
  yuzey.scrollTop = 0;
  yuzey.firstElementChild.classList.add("gel");
}
const masaBos = (baslik, metin = "") => `<div class="masa-bos"><strong>${baslik}</strong>${metin}</div>`;

function masayiCiz(animasyon = false) {
  $("#araclar").innerHTML = "";
  if (durum.sekme === "kesilenler") { belgeMasasi(animasyon); return; }
  if (durum.iadeAcik && durum.iadeler.length) { iadeMasasi(animasyon); return; }
  if (durum.teslim && durum.bekleyenler.length) { teslimMasasi(animasyon); return; }
  const f = durum.siparisler.find((x) => x.siparis_id === durum.acik);
  if (!f) {
    masayaKoy(durum.ilkYukleme ? masaBos("Siparişler geliyor") : masaBos("Masa boş", "Bir sipariş seçince faturası burada açılır."));
    return;
  }
  const notlar = f.uyarilar.filter((u) => !/^(Yuvarlama|Kurumsal)|elle doldurulmalı/.test(u));
  $("#araclar").innerHTML = `<button data-is="duzenle">${durum.duzenleniyor ? "Düzenlemeyi bitir" : "Alıcıyı düzenle"}</button>
    <button data-is="${f.gizli ? "goster" : "gizle"}">${f.gizli ? "Yeniden göster" : "Listeden gizle"}</button>
    ${notlar.map((u) => `<div class="uyari">${kacis(u)}</div>`).join("")}`;
  masayaKoy(kagit(f, {
    canli: true, dipnot: "Kesilecek faturanın önizlemesi.",
    tarih: $("#fatura-tarihi").value === "bugun" ? bugunTr() : f.tarih,
  }), animasyon);
}

$("#araclar").addEventListener("click", async (o) => {
  const is = o.target.dataset.is;
  if (!is) return;
  const f = durum.siparisler.find((x) => x.siparis_id === durum.acik);
  const b = durum.kesilenler?.find((x) => x.belge_no === durum.acikBelge);
  try {
    if (is === "duzenle") {
      durum.duzenleniyor = !durum.duzenleniyor;
      masayiCiz();
      if (durum.duzenleniyor) ($("#alici-formu .bosalan") || $("#f-ad")).focus();
    } else if (is === "gizle" || is === "goster") {
      await cagir(is === "gizle" ? "/api/gizle" : "/api/gizlemeyi-kaldir", { siparis_idler: [f.siparis_id] });
      mesaj(is === "gizle" ? `${f.siparis_no} gizlendi.` : `${f.siparis_no} yeniden listede.`);
      durum.secili.delete(f.siparis_id);
      Object.assign(durum, { acik: null, duzenleniyor: false });
      await yenile();
    } else if (is === "resmi") {
      await cagir("/api/tarayicida-ac", { sayfa: "fatura", belge_no: b.belge_no });
    } else if (is === "yazdir") {
      print();
    } else if (is === "mail") {
      await tekMail(b, o.target);
    } else if (is === "geri") {
      await geriAl(b);
    }
  } catch (h) { mesaj(h.message, "hata"); }
});
$("#yuzey").addEventListener("input", (o) => {
  if (!o.target.closest("#alici-formu")) return;
  (durum.duzeltmeler[durum.acik] ||= {})[o.target.name] = o.target.value;
  siparisleriCiz();
});
$("#yuzey").addEventListener("submit", (o) => {
  o.preventDefault();
  durum.duzenleniyor = false;
  siparisleriCiz();
  masayiCiz();
});

// ─── hazırlama ───────────────────────────────────────────────────

$("#hazirla").addEventListener("click", async () => {
  const secilenler = seciliSiparisler();
  if (!secilenler.length) return;
  const yolda = secilenler.filter((f) => !f.internet.kargo_tarihi);
  if (yolda.length && !await onay("Kargolanmamış sipariş var",
    `${yolda.map((f) => f.siparis_no).join(", ")} henüz kargolanmadı. Faturada kargo bilgisi olmayacak.`, "Yine de Hazırla")) return;
  hatalariTemizle();
  Object.assign(durum, { hazirlaniyor: true, duzenleniyor: false });
  $("#hazirla").disabled = true;
  $("#hazirla").textContent = "Hazırlanıyor…";
  $("#akis").classList.add("acik");
  let oldu = false;
  try {
    const veri = await cagir("/api/xml-uret", {
      siparis_idler: secilenler.map((f) => f.siparis_id), duzeltmeler: durum.duzeltmeler,
      beklenen_toplamlar: Object.fromEntries(secilenler.map((f) => [f.siparis_id, f.toplam])),
      bugun_tarihli: $("#fatura-tarihi").value === "bugun",
    });
    if (veri.hata) mesaj(`${veri.hata} Kalan ${veri.uretilmeyen} fatura hazırlanmadı.`, "hata");
    const bitenler = new Set(veri.faturalar.map((f) => f.siparis_id));
    durum.siparisler = durum.siparisler.filter((f) => !bitenler.has(f.siparis_id));
    bitenler.forEach((id) => { durum.secili.delete(id); delete durum.duzeltmeler[id]; });
    durum.kesilenler = null;
    await bekleyenleriYukle();
    durum.iadeAcik = false;
    teslimiAc(bitenler);
    oldu = true;
  } catch (h) { mesaj(h.message, "hata"); }
  durum.hazirlaniyor = false;
  $("#akis").classList.remove("acik");
  siparisleriCiz();
  masayiCiz(oldu);
});

// ─── portala yükleme ─────────────────────────────────────────────

async function bekleyenleriYukle() {
  durum.bekleyenler = (await cagir("/api/bekleyenler")).taslaklar;
  $("#bekleyen").hidden = !durum.bekleyenler.length;
  $("#bekleyen-baslik").textContent = `${durum.bekleyenler.length} fatura portala yüklenmeyi bekliyor`;
}
function teslimiAc(idler) {
  durum.teslim = { secili: new Set(idler || durum.bekleyenler.map((b) => b.siparis_id)), adim: 0, mail: true };
}
$("#bekleyen").addEventListener("click", () => {
  durum.iadeAcik = false;
  teslimiAc();
  durum.duzenleniyor = false;
  isaretle("#liste-siparis", "siparis", null);
  masayiCiz(true);
});

function teslimMasasi(animasyon) {
  const t = durum.teslim, sec = durum.bekleyenler.filter((b) => t.secili.has(b.siparis_id)), n = sec.length;
  const kapali = n ? "" : "disabled";
  masayaKoy(`<article class="kagit teslim">
    <h2>${durum.bekleyenler.length} fatura yüklenmeye hazır</h2>
    <ol class="adimlar">
      <li class="${t.adim >= 1 ? "bitti" : ""}"><p>Fatura dosyalarının klasörünü aç.</p>
        <button data-teslim="dosya" class="${t.adim < 1 ? "birincil" : ""}" ${kapali}>Dosyaları Aç</button></li>
      <li class="${t.adim >= 2 ? "bitti" : ""}"><p>e-Faturam'da <b>Toplu Fatura Oluştur</b> altındaki <b>XML</b> sayfasına zip dosyasını bırak.
        Sonra <b>Taslak</b> sayfasında hepsini seçip <b>Gönder</b>'e bas.</p>
        <button data-teslim="portal" class="${t.adim === 1 ? "birincil" : ""}">e-Faturam'ı Aç</button></li>
      <li><p>Gönderdiysen burada işaretle. Siparişler Shopify'da faturalandı olarak görünür.</p>
        ${durum.mailHazir ? `<div class="mail-sec"><label><input type="checkbox" data-teslim-mail ${t.mail ? "checked" : ""}> Faturaları müşterilere maille gönder</label>
        <button data-teslim="mail" class="sade" ${kapali}>Gidecek maili gör</button></div>`
    : '<p class="mail-not">Müşterilere mail gitmesi için Ayarlar\'dan e-posta şifreni gir.</p>'}
        <button data-teslim="isaretle" class="${t.adim >= 2 ? "birincil" : ""}" ${kapali}>${n > 1 ? `${n} Faturayı` : "Faturayı"} Kesildi İşaretle</button>
        <button data-teslim="vazgec" class="sade" ${kapali}>Vazgeç</button>
        <div id="teslim-ilerleme" hidden><div class="cubuk"><i></i></div><span></span></div></li>
    </ol>
    <table><thead><tr><th></th><th>Sipariş</th><th>Fatura no</th><th>Fatura tarihi</th><th class="s">Tutar</th></tr></thead>
      <tbody>${durum.bekleyenler.map((b) => `<tr>
        <td><input type="checkbox" data-teslim-sec="${kacis(b.siparis_id)}" aria-label="${kacis(b.siparis_no)} seç" ${t.secili.has(b.siparis_id) ? "checked" : ""}></td>
        <td>${kacis(b.siparis_no)}</td><td>${kacis(b.belge_no)}</td><td>${isoTr(b.fatura_tarihi)}</td><td class="s">${para(b.tutar)}</td></tr>`).join("")}</tbody></table>
    <div class="toplamlar"><div class="son"><span>${n} fatura</span><span>${para(sec.reduce((x, b) => x + parseFloat(b.tutar || 0), 0))}</span></div></div>
  </article>`, animasyon);
}

$("#yuzey").addEventListener("click", async (o) => {
  const sec = o.target.dataset.teslimSec, is = o.target.dataset.teslim, t = durum.teslim;
  if (sec) {
    if (o.target.checked) t.secili.add(sec); else t.secili.delete(sec);
    teslimMasasi();
    return;
  }
  if (o.target.matches("[data-teslim-mail]")) { t.mail = o.target.checked; return; }
  if (!is) return;
  const idler = durum.bekleyenler.filter((b) => t.secili.has(b.siparis_id)).map((b) => b.siparis_id);
  try {
    if (is === "dosya") {
      const v = await cagir("/api/dosyalari-ac", { siparis_idler: idler });
      t.adim = Math.max(t.adim, 1);
      teslimMasasi();
      mesaj(`Klasör açıldı. Yükleyeceğin dosya: ${v.zip}`);
    } else if (is === "portal") {
      await cagir("/api/tarayicida-ac", { sayfa: "portal" });
      t.adim = 2;
      teslimMasasi();
    } else if (is === "mail") {
      await mailiGoster(durum.bekleyenler.filter((b) => idler.includes(b.siparis_id)).map((b) => b.belge_no));
    } else if (is === "isaretle") {
      if (!await onay("Portalda gönderdin mi?",
        `${idler.length} sipariş faturalandı olarak işaretlenecek${t.mail && durum.mailHazir ? " ve faturalar müşterilere maille gidecek" : ""}. Taslakta kalan fatura resmî sayılmaz.`,
        "Gönderdim, İşaretle")) return;
      const nolar = t.mail && durum.mailHazir ? durum.bekleyenler.filter((b) => idler.includes(b.siparis_id)).map((b) => b.belge_no) : [];
      await topluIs("/api/isaretle", idler, "isaretlenen", (n) => `${n} fatura kesildi olarak işaretlendi.`, nolar);
    } else if (is === "vazgec") {
      if (!await onay("Bu faturalardan vazgeçilsin mi?",
        `${idler.length} sipariş yeniden kesilecekler listesine döner ve sonra yeni numara alır.\n\nPortala yüklediysen önce oradan sil.`, "Geri Al")) return;
      await topluIs("/api/faturayi-geri-al", idler, "geri_alinan", (n) => `${n} sipariş listeye döndü.`);
    }
  } catch (h) { mesaj(h.message, "hata"); }
});

/** Kesilen faturaları birer birer müşterilere gönderir. */
async function mailleriGonder(nolar, ilerleme) {
  let giden = 0;
  const hatalar = [];
  for (const [i, no] of nolar.entries()) {
    ilerleme(i, nolar.length);
    try { giden += (await cagir("/api/mail-gonder", { belge_no: no })).gonderildi ? 1 : 0; } catch (h) { hatalar.push(h.message); }
  }
  ilerleme(nolar.length, nolar.length);
  return { giden, hatalar };
}

async function topluIs(yol, idler, sayac, bitince, mailNolari = []) {
  hatalariTemizle();
  document.querySelectorAll("[data-teslim], [data-teslim-sec]").forEach((d) => { d.disabled = true; });
  const kutu = $("#teslim-ilerleme");
  kutu.hidden = false;
  const goster = (n, m) => {
    kutu.querySelector("i").style.width = n * 100 / m + "%";
    kutu.querySelector("span").textContent = `${n} / ${m}`;
  };
  goster(0, idler.length);
  let sonuc = null, sorun = null;
  try { sonuc = await parcaParca(yol, idler, sayac, goster); } catch (h) { sorun = h; }
  let mail = null;
  if (mailNolari.length && sonuc && !sonuc.hatalar.length) {
    mail = await mailleriGonder(mailNolari, (n, m) => {
      goster(n, m);
      kutu.querySelector("span").textContent = `Müşterilere gönderiliyor, ${n} / ${m}`;
    });
  }
  Object.assign(durum, { kesilenler: null, teslim: null, acik: null });
  // Mesajlar yenilemeden sonra yazılır; yenileme eski hataları temizliyor.
  await yenile();
  if (sorun) mesaj(sorun.message, "hata");
  if (sonuc) {
    mesaj(bitince(sonuc.tamam), sonuc.hatalar.length ? "uyari" : "");
    sonuc.hatalar.forEach((h) => mesaj(h, "hata"));
    if (mailNolari.length && !mail) mesaj("Mailler gönderilmedi. Kesilenler'den tek tek gönderebilirsin.", "uyari");
  }
  if (mail?.giden) mesaj(`${mail.giden} müşteriye faturası gönderildi.`);
  mail?.hatalar.forEach((h) => mesaj(h, "hata"));
}

// ─── iptal ve iade ───────────────────────────────────────────────

async function iadeleriYukle() {
  durum.iadeler = (await cagir("/api/iadeler")).iadeler;
  const n = durum.iadeler.length;
  $("#iade").hidden = !n;
  $("#iade-baslik").textContent = n === 1
    ? `${durum.iadeler[0].siparis_no} faturası kesildikten sonra ${durum.iadeler[0].iptal ? "iptal" : "iade"} edildi`
    : `${n} sipariş faturası kesildikten sonra iptal ya da iade edildi`;
}
$("#iade").addEventListener("click", () => {
  Object.assign(durum, { iadeAcik: true, teslim: null, duzenleniyor: false });
  isaretle("#liste-siparis", "siparis", null);
  masayiCiz(true);
});

function iadeMasasi(animasyon) {
  masayaKoy(`<article class="kagit teslim">${durum.iadeler.map((i) => `
    <section class="iade-kart"><h2>${kacis(i.siparis_no)} ${i.iptal ? "iptal edildi" : i.kismi ? "kısmen iade edildi" : "iade edildi"}</h2>
      ${kacis(aliciAdi(i.alici))}<br>Fatura: ${kacis(i.belge_no)}, ${para(i.tutar)}<br>Müşteriye iade edilen: ${para(i.iade_tutari)}
      <div class="yol"><h3>Ürün müşteriye hiç gitmediyse</h3>
        <p>e-Faturam'da <b>Giden Fatura</b> listesinden bu faturayı seçip iptal et, sonra buraya dön.${i.kismi ? " Sipariş, kalan tutarla yeniden kesilecekler listesine gelir." : ""} Portal süre geçti derse mali müşavirine sor.</p>
        <button data-iade="portal">e-Faturam'ı Aç</button>
        <button data-iade="iptal" data-no="${kacis(i.belge_no)}">Portalda İptal Ettim</button></div>
      <div class="yol"><h3>Ürün müşteriden geri geldiyse</h3>
        <p>Faturayı iptal etme. Müşteri faturadaki iade bölümünü doldurup imzalar ve ürünle gönderir. Bu belgeyi sakla, mali müşavirine ver.</p>
        <button data-iade="belge" data-no="${kacis(i.belge_no)}">İmzalı Belgeyi Aldım</button></div>
    </section>`).join("")}</article>`, animasyon);
}

$("#yuzey").addEventListener("click", async (o) => {
  const is = o.target.dataset.iade, i = durum.iadeler.find((x) => x.belge_no === o.target.dataset.no);
  if (!is) return;
  try {
    if (is === "portal") { await cagir("/api/tarayicida-ac", { sayfa: "portal" }); return; }
    if (is === "iptal") {
      if (!await onay("Fatura portalda iptal edildi mi?",
        `${i.belge_no} uygulamada da iptal sayılacak. Portalda duruyorsa önce oradan iptal et.`, "Evet, İptal Ettim")) return;
      const v = await cagir("/api/faturayi-geri-al", { siparis_idler: [i.siparis_id] });
      if (v.hatalar.length) throw new Error(v.hatalar[0]);
      mesaj(`${i.belge_no} iptal edildi olarak kaydedildi.`);
    } else {
      await cagir("/api/iade-kapat", { belge_no: i.belge_no, iade_durumu: i.iade_durumu });
      mesaj(`${i.siparis_no} iadesi kapatıldı.`);
    }
    Object.assign(durum, { kesilenler: null, iadeAcik: false });
    await yenile();
  } catch (h) { mesaj(h.message, "hata"); }
});

// ─── kesilenler ──────────────────────────────────────────────────

const AYLAR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const belgeGunu = (b) => b.fatura_tarihi || b.olusturma.slice(0, 10);
const gecerli = (b) => b.durum !== "iptal";
const tutarToplami = (liste) => liste.reduce((t, b) => t + parseFloat(b.tutar || 0), 0);

async function kesilenleriAc() {
  if (!durum.kesilenler) {
    $("#liste-kesilen").innerHTML = '<div class="iskelet"></div>'.repeat(6);
    try {
      durum.kesilenler = (await cagir("/api/gecmis")).belgeler;
    } catch (h) {
      mesaj(h.message, "hata");
      $("#liste-kesilen").innerHTML = '<div class="bos"><strong>Kayıtlar açılamadı</strong>Yenile\'ye bas.</div>';
      return;
    }
  }
  if (!durum.kesilenler.some((b) => b.belge_no === durum.acikBelge)) {
    durum.acikBelge = durum.kesilenler.find(gecerli)?.belge_no || null;
  }
  kesilenleriCiz();
  masayiCiz(true);
  eskileriTamamla();
}

/** Eski faturalarda yalnızca numara saklanmıştı; içeriklerini siparişten bir kez tamamlar. */
async function eskileriTamamla() {
  if (durum.tamamlandi) return;
  durum.tamamlandi = true;
  const eksik = durum.kesilenler.filter((b) => !b.icerik && gecerli(b)).map((b) => b.belge_no);
  if (!eksik.length) return;
  const kutu = $("#tamamlama");
  kutu.hidden = false;
  try {
    for (let i = 0; i < eksik.length; i += 25) {
      $("#tamamlama-yazi").textContent = `Eski faturaların ayrıntıları alınıyor, ${i} / ${eksik.length}`;
      kutu.querySelector("i").style.width = i * 100 / eksik.length + "%";
      const { tamamlanan } = await cagir("/api/gecmis/tamamla", { belge_nolar: eksik.slice(i, i + 25) });
      tamamlanan.forEach((t) => {
        const b = durum.kesilenler?.find((x) => x.belge_no === t.belge_no);
        if (b) b.icerik = t.icerik;
      });
    }
  } catch { durum.tamamlandi = false; }
  kutu.hidden = true;
  if (durum.sekme === "kesilenler" && durum.kesilenler) { kesilenleriCiz(); masayiCiz(); }
}

function kesilenleriCiz() {
  const gecerliler = durum.kesilenler.filter(gecerli), aylar = new Map();
  gecerliler.forEach((b) => {
    const a = belgeGunu(b).slice(0, 7);
    aylar.set(a, (aylar.get(a) || 0) + parseFloat(b.tutar || 0));
  });
  $("#aylar").innerHTML = [["", "Tümü", tutarToplami(gecerliler)],
    ...[...aylar].sort().reverse().map(([a, t]) => [a, `${AYLAR[+a.slice(5) - 1]} ${a.slice(0, 4)}`, t])]
    .map(([a, ad, t]) => `<button data-ay="${a}" aria-pressed="${durum.ay === a}">${ad}<small>${para(t)}</small></button>`).join("");
  const ara = $("#ara-kesilen").value.trim().toLocaleLowerCase("tr");
  const liste = durum.kesilenler.filter((b) => (!durum.ay || belgeGunu(b).startsWith(durum.ay))
    && aramayaUyar([b.belge_no, b.siparis_no, b.icerik ? aliciAdi(b.icerik.alici) : "", b.ettn].join(" "), ara));
  const mailYazisi = (b) => gecerli(b) ? (b.mail_zamani ? ", mail gitti" : "") + (b.iade_durumu ? ", iade edildi" : "") : "";
  const DURUM_YAZISI = { iptal: ", geri alındı", uretildi: ", yüklenmeyi bekliyor" };
  $("#liste-kesilen").innerHTML = liste.map((b) => `
    <div class="satir tek ${gecerli(b) ? "" : "iptal"}" data-belge="${kacis(b.belge_no)}" tabindex="0" aria-current="${b.belge_no === durum.acikBelge}">
      <div class="kim"><span>${kacis(b.siparis_no)}</span>${kacis(b.icerik ? aliciAdi(b.icerik.alici) : "")}</div>
      <div class="tutar">${para(b.tutar)}</div>
      <div class="ne">${kacis(b.belge_no)}${DURUM_YAZISI[b.durum] || ""}${mailYazisi(b)}</div><div class="gun">${isoTr(belgeGunu(b))}</div></div>`).join("")
    || `<div class="bos"><strong>${durum.kesilenler.length ? "Eşleşen fatura yok" : "Henüz fatura kesilmedi"}</strong></div>`;
  const g = liste.filter(gecerli), kdvBelli = g.length && g.every((b) => b.icerik);
  $("#kesilen-adet").textContent = `${g.length} fatura`
    + (kdvBelli ? `, KDV ${para(g.reduce((t, b) => t + parseFloat(b.icerik.kdv), 0))}` : "");
  akit($("#kesilen-tutar"), tutarToplami(g));
}
function belgeyiAc(no) {
  if (durum.acikBelge === no) return;
  durum.acikBelge = no;
  isaretle("#liste-kesilen", "belge", no);
  masayiCiz(true);
}
$("#liste-kesilen").addEventListener("click", (o) => {
  const s = o.target.closest("[data-belge]");
  if (s) belgeyiAc(s.dataset.belge);
});
$("#aylar").addEventListener("click", (o) => {
  const d = o.target.closest("[data-ay]");
  if (d) { durum.ay = d.dataset.ay; kesilenleriCiz(); }
});
$("#ara-kesilen").addEventListener("input", () => { if (durum.kesilenler) kesilenleriCiz(); });

function belgeMasasi(animasyon) {
  const b = durum.kesilenler?.find((x) => x.belge_no === durum.acikBelge);
  if (!b) { masayaKoy(masaBos("Masa boş", "Bir fatura seçince burada açılır.")); return; }
  $("#araclar").innerHTML = `${b.durum === "yuklendi" && b.ettn ? '<button data-is="resmi">Resmî faturayı aç</button>' : ""}
    ${b.icerik && b.durum === "yuklendi" ? `<button data-is="mail">${b.mail_zamani ? "Yeniden mail at" : "Müşteriye mail at"}</button>` : ""}
    ${b.icerik ? '<button data-is="yazdir">Yazdır</button>' : ""}${b.durum === "yuklendi" ? '<button data-is="geri">Geri al</button>' : ""}`;
  if (!b.icerik) {
    masayaKoy(masaBos(kacis(b.belge_no), gecerli(b)
      ? "Bu faturanın ayrıntısı kayıtlı değil. Resmî faturadan bakabilirsin." : "Bu fatura geri alındı."));
    return;
  }
  const damga = b.durum === "yuklendi" && b.iade_durumu ? "İade edildi" : { yuklendi: "Kesildi", iptal: "Geri alındı" }[b.durum];
  masayaKoy(kagit(b.icerik, {
    faturaNo: b.belge_no, tarih: isoTr(belgeGunu(b)), ettn: b.ettn, damga: damga && { metin: damga, yeni: animasyon },
    dipnot: (b.icerik.yeniden ? "Sipariş bilgilerinden yeniden oluşturuldu." : "Bilgi amaçlı görünüm.") + " Geçerli olan resmî faturadır.",
  }), animasyon);
}

/**
 * Mailin HTML'ini doğrudan pencereye çizer. Ayrı bir çerçevede (iframe)
 * çizilirken içerik bazen sekme değiştirilene kadar boş kalıyordu. Gölge kök,
 * mail ile uygulamanın stillerini birbirinden ayırır.
 */
function mailMetniniCiz(html) {
  const yer = $("#mail-metin"), govde = new DOMParser().parseFromString(html, "text/html").body;
  let kok = yer.shadowRoot;
  if (!kok) {
    kok = yer.attachShadow({ mode: "open" });
    // Bağlantılar uygulama penceresini başka sayfaya götürmesin. (Gölge kökte
    // `onclick` özelliği yok, addEventListener şart.)
    kok.addEventListener("click", (o) => { if (o.target.closest("a")) o.preventDefault(); });
  }
  kok.innerHTML = "<style>:host { all: initial; color-scheme: light; } div { min-height: 100%; }</style><div></div>";
  const kap = kok.querySelector("div");
  kap.style.cssText = govde.style.cssText;
  kap.append(...govde.childNodes);
  yer.scrollTop = 0;
}

/** Gidecek maili gösterir. `gonder` verilirse onay yerine geçer: basılırsa true döner. */
async function mailiGoster(nolar, { gonder = "", konu = "", metin = "" } = {}) {
  const pencere = $("#mail"), cerceve = $("#mail-cerceve");
  let sira = 0, gorunum = "mail", veri = null;
  const ciz = () => {
    document.querySelectorAll("[data-mail-gorunum]").forEach((d) => d.setAttribute("aria-pressed", d.dataset.mailGorunum === gorunum));
    const mail = gorunum === "mail";
    $("#mail-metin").hidden = !mail;
    cerceve.hidden = mail;
    if (mail) mailMetniniCiz(veri.html);
    else cerceve.src = "/?belge=" + encodeURIComponent(veri.belge_no);
  };
  const getir = async () => {
    veri = await cagir("/api/mail-onizleme", { belge_no: nolar[sira] || "", konu, metin });
    $("#mail-kimden").textContent = veri.kimden;
    $("#mail-kime").textContent = veri.kime || "E-posta adresi yok, bu müşteriye mail gitmez";
    $("#mail-konu").textContent = veri.konu;
    $("[data-mail-gorunum=ek]").disabled = !veri.belge_no;
    $("#mail-sira").textContent = nolar.length > 1 ? `${sira + 1} / ${nolar.length}` : "";
    $("#mail-onceki").hidden = $("#mail-sonraki").hidden = nolar.length < 2;
    $("#mail-onceki").disabled = sira === 0;
    $("#mail-sonraki").disabled = sira >= nolar.length - 1;
    ciz();
  };
  const git = (fark) => { sira += fark; getir().catch((h) => mesaj(h.message, "hata")); };
  await getir();
  $("#mail-gonder").hidden = !gonder;
  $("#mail-gonder").textContent = gonder;
  document.querySelectorAll("[data-mail-gorunum]").forEach((d) => { d.onclick = () => { gorunum = d.dataset.mailGorunum; ciz(); }; });
  $("#mail-onceki").onclick = () => git(-1);
  $("#mail-sonraki").onclick = () => git(1);
  $("#mail-kapat").onclick = () => pencere.close("");
  $("#mail-gonder").onclick = () => pencere.close("evet");
  pencere.returnValue = "";
  pencere.showModal();
  return new Promise((coz) => { pencere.onclose = () => coz(pencere.returnValue === "evet"); });
}

async function tekMail(b, dugme) {
  if (!durum.mailHazir) { mesaj("Önce Ayarlar'dan e-posta şifreni gir.", "uyari"); return; }
  const adres = b.icerik.alici.eposta;
  if (!adres) { mesaj("Bu müşterinin e-posta adresi yok.", "hata"); return; }
  if (!await mailiGoster([b.belge_no], { gonder: b.mail_zamani ? "Yeniden Gönder" : "Gönder" })) return;
  dugme.disabled = true;
  dugme.textContent = "Gönderiliyor…";
  $("#akis").classList.add("acik");
  try {
    await cagir("/api/mail-gonder", { belge_no: b.belge_no, tekrar: true });
    b.mail_zamani = new Date().toISOString();
    mesaj("Fatura gönderildi.");
  } finally {
    $("#akis").classList.remove("acik");
    kesilenleriCiz();
    masayiCiz();
  }
}

async function geriAl(b) {
  if (!await onay(`${b.belge_no} geri alınsın mı?`,
    `${b.siparis_no} yeniden kesilecekler listesine döner. Bu yalnızca uygulamadaki kaydı değiştirir.\n\n`
    + "Gönderilmiş faturayı önce e-Faturam'dan iptal et; yoksa aynı siparişe iki fatura kesilmiş olur.", "Geri Al")) return;
  const v = await cagir("/api/faturayi-geri-al", { siparis_idler: [b.siparis_id] });
  if (v.hatalar.length) { v.hatalar.forEach((h) => mesaj(h, "hata")); return; }
  mesaj(`${b.siparis_no} listeye döndü.`);
  durum.kesilenler = null;
  await kesilenleriAc();
  yenile();
}

// ─── sekmeler ────────────────────────────────────────────────────

function sekmeyiAc(ad) {
  if (durum.sekme === ad) return;
  Object.assign(durum, { sekme: ad, duzenleniyor: false });
  document.querySelectorAll("[data-sekme]").forEach((d) => d.setAttribute("aria-selected", d.dataset.sekme === ad));
  $("#sol-siparisler").hidden = ad !== "siparisler";
  $("#sol-kesilenler").hidden = ad !== "kesilenler";
  if (ad === "kesilenler") kesilenleriAc(); else masayiCiz(true);
}
document.querySelectorAll("[data-sekme]").forEach((d) => d.addEventListener("click", () => sekmeyiAc(d.dataset.sekme)));
$("#yenile").addEventListener("click", async () => {
  guncellemeyeBak();
  durum.kesilenler = null;
  await yenile();
  if (durum.sekme === "kesilenler") kesilenleriAc();
});
// Uygulama açık unutulduysa pencereye dönünce liste kendiliğinden tazelenir.
addEventListener("focus", () => {
  if (!durum.ilkYukleme && !durum.duzenleniyor && !durum.teslim && !durum.iadeAcik && !durum.hazirlaniyor
    && !document.querySelector("dialog[open]") && Date.now() - durum.sonYenileme > 10 * 60 * 1000) { yenile(); guncellemeyeBak(); }
});

// ─── ayarlar ─────────────────────────────────────────────────────

const AYAR = {
  "a-magaza": "shopify_magaza", "a-istemci": "shopify_istemci_kimligi", "a-site": "site_adresi",
  "a-s-tckn": "satici_tckn", "a-s-vd": "satici_vergi_dairesi", "a-s-ad": "satici_ad", "a-s-soyad": "satici_soyad",
  "a-s-unvan": "satici_unvan", "a-s-mahalle": "satici_mahalle", "a-s-bina": "satici_bina_no", "a-s-kapi": "satici_kapi_no",
  "a-s-ilce": "satici_ilce", "a-s-il": "satici_il", "a-s-posta": "satici_posta_kodu", "a-s-tel": "satici_telefon",
  "a-s-eposta": "satici_eposta", "a-seri": "fatura_seri", "a-kargo-unvan": "kargo_unvan", "a-kargo-vkn": "kargo_vkn",
  "a-eposta": "eposta_adresi", "a-eposta-sunucu": "eposta_sunucu",
  "a-eposta-konu": "eposta_konu", "a-eposta-metin": "eposta_metin",
};
// Sıra yalnızca elle değiştirilirse gönderilir; yoksa kaydetmek sayacı geri sarardı.
let yuklenenSira = "";

async function ayarlariYukle() {
  const a = await cagir("/api/ayarlar"), d = a.duzenlenebilir;
  for (const [id, ad] of Object.entries(AYAR)) $("#" + id).value = d[ad] || "";
  yuklenenSira = String(d.fatura_sira ?? 0);
  $("#a-sira").value = yuklenenSira;
  $("#a-kdv").value = a.kdv_orani;
  $("#a-kargo").checked = a.kargo_ayri;
  $("#a-gizli-kayitli").hidden = !a.dolu_gizliler.shopify_gizli_anahtar;
  $("#a-eposta-kayitli").hidden = !a.dolu_gizliler.eposta_sifre;
  Object.assign(durum, { satici: a.satici, surum: a.surum, mailHazir: a.mail_hazir });
  if (!$("#surum").textContent) $("#surum").textContent = a.surum;
  // Form dolmadan kaydedilirse ayarlar silinebilirdi.
  $("#a-kaydet").disabled = $("#a-sina").disabled = $("#a-mail-dene").disabled = false;
  return a;
}
function ayarFormu() {
  const g = { shopify_gizli_anahtar: $("#a-gizli").value, eposta_sifre: $("#a-eposta-sifre").value, kdv_orani: $("#a-kdv").value, kargo_ayri: $("#a-kargo").checked };
  for (const [id, ad] of Object.entries(AYAR)) g[ad] = $("#" + id).value;
  if ($("#a-sira").value.trim() !== yuklenenSira) g.fatura_sira = $("#a-sira").value;
  return g;
}
async function ayarlariAc() {
  $("#a-sinav").innerHTML = $("#a-ornek-sonuc").innerHTML = $("#a-mail-sonuc").innerHTML = "";
  if (!$("#ayarlar").open) $("#ayarlar").showModal();
  try {
    await ayarlariYukle();
    $("#a-yer").textContent = "Kayıtların yeri: " + (await cagir("/api/tani")).klasor;
  } catch (h) { mesaj(h.message, "hata"); }
}
const sonucKutusu = (metin, iyi) => `<div class="sonuc ${iyi ? "" : "hata"}">${kacis(metin)}</div>`;

$("#ayarlar-ac").addEventListener("click", ayarlariAc);
$("#a-kapat").addEventListener("click", () => $("#ayarlar").close());
$("#a-kaydet").addEventListener("click", async () => {
  const d = $("#a-kaydet");
  d.disabled = true;
  d.textContent = "Kaydediliyor…";
  try {
    const s = await cagir("/api/ayarlar", { ayarlar: ayarFormu() });
    $("#a-gizli").value = $("#a-eposta-sifre").value = "";
    await ayarlariYukle();
    $("#ayarlar").close();
    await yenile();
    mesaj("Ayarlar kaydedildi.");
    if (s.sira_indirilemedi) mesaj("Sıra, daha önce verilmiş en büyük fatura numarasının altına inemez.", "uyari");
  } catch (h) {
    $("#a-sinav").innerHTML = sonucKutusu(h.message);
    $("#a-sinav").scrollIntoView({ block: "center" });
  }
  d.disabled = false;
  d.textContent = "Kaydet";
});
$("#a-sina").addEventListener("click", async () => {
  const d = $("#a-sina");
  d.disabled = true;
  d.textContent = "Deneniyor…";
  try {
    await cagir("/api/ayarlar", { ayarlar: ayarFormu() });
    $("#a-gizli").value = "";
    const s = (await cagir("/api/baglanti-testi", {})).shopify;
    await ayarlariYukle();
    $("#a-sinav").innerHTML = sonucKutusu(s.mesaj, s.durum === "iyi");
  } catch (h) { $("#a-sinav").innerHTML = sonucKutusu(h.message); }
  d.disabled = false;
  d.textContent = "Shopify Bağlantısını Dene";
});
$("#a-mail-onizle").addEventListener("click", () => {
  mailiGoster([], { konu: $("#a-eposta-konu").value, metin: $("#a-eposta-metin").value })
    .catch((h) => { $("#a-mail-sonuc").innerHTML = sonucKutusu(h.message); });
});
$("#a-mail-dene").addEventListener("click", async () => {
  const d = $("#a-mail-dene");
  d.disabled = true;
  d.textContent = "Gönderiliyor…";
  try {
    await cagir("/api/ayarlar", { ayarlar: ayarFormu() });
    $("#a-eposta-sifre").value = "";
    await ayarlariYukle();
    $("#a-mail-sonuc").innerHTML = sonucKutusu(`Gönderildi. ${(await cagir("/api/mail-dene", {})).adres} kutusuna bak.`, true);
  } catch (h) { $("#a-mail-sonuc").innerHTML = sonucKutusu(h.message); }
  d.disabled = false;
  d.textContent = "Kendime Deneme Maili Gönder";
});
$("#a-ornek").addEventListener("change", async (o) => {
  const dosya = o.target.files[0];
  if (!dosya) return;
  try {
    const v = await cagir("/api/ornekten-doldur", { xml: await dosya.text() });
    await ayarlariYukle();
    const ayni = v.ornek_seri && v.ornek_seri === $("#a-seri").value;
    $("#a-ornek-sonuc").innerHTML = sonucKutusu(ayni
      ? `Bilgiler dolduruldu. ${v.ornek_seri} serisi portalda kullanılıyor, başka bir seri seç.` : "Bilgiler dolduruldu.", !ayni);
  } catch (h) { $("#a-ornek-sonuc").innerHTML = sonucKutusu(h.message); }
  o.target.value = "";
});

// ─── güncelleme ──────────────────────────────────────────────────

let guncellemeUrl = "";
async function guncellemeyeBak() {
  // İndirme sürerken ya da kurulum bitmişken şeridi yeniden açma.
  if ($("#guncelleme-kur").disabled) return;
  $("#surum").textContent = `${durum.surum || ""} denetleniyor…`;
  try {
    const g = await cagir("/api/guncelleme");
    $("#surum").textContent = `${durum.surum}, ${g.var ? "yenisi " + g.surum : g.denetlenemedi ? "denetlenemedi" : "güncel"}`;
    if (!g.var || !g.kurulabilir) return;
    guncellemeUrl = g.indirme_url;
    $("#guncelleme-baslik").textContent = `Yeni sürüm hazır: ${g.surum}`;
    $("#guncelleme-aciklama").textContent = (g.notlar || "").split("\n")[0];
    $("#guncelleme").hidden = false;
  } catch { $("#surum").textContent = `${durum.surum || ""}, denetlenemedi`; }
}
$("#surum").addEventListener("click", guncellemeyeBak);
$("#guncelleme-sonra").addEventListener("click", () => { $("#guncelleme").hidden = true; });
$("#guncelleme-kur").addEventListener("click", async () => {
  const d = $("#guncelleme-kur"), sonra = $("#guncelleme-sonra"), yazi = $("#guncelleme-aciklama");
  d.disabled = sonra.disabled = true;
  $("#guncelleme-cubuk").hidden = false;
  try {
    await cagir("/api/guncelleme/indir", { url: guncellemeUrl });
    for (;;) {
      const i = await cagir("/api/guncelleme/durum");
      $("#guncelleme-cubuk i").style.width = (i.yuzde || 0) + "%";
      yazi.textContent = `İndiriliyor, %${i.yuzde || 0}`;
      if (i.asama === "hazir") break;
      if (i.asama === "hata") throw new Error(i.hata || "İndirilemedi.");
      await new Promise((r) => setTimeout(r, 400));
    }
    yazi.textContent = "Kuruluyor…";
    const k = await cagir("/api/guncelleme/kur", {});
    if (!k.tamam) throw new Error(k.hata || "Kurulamadı.");
    if (k.yeniden_basliyor) {
      $("#guncelleme-baslik").textContent = "Güncellendi";
      yazi.textContent = "Uygulama kapanıp yeni sürümle açılıyor…";
      return;
    }
    $("#guncelleme").hidden = true;
    mesaj("Güncelleme kuruldu. Uygulamayı kapatıp yeniden aç.", "uyari");
  } catch (h) {
    mesaj("Güncelleme yapılamadı. " + h.message, "hata");
    $("#guncelleme-cubuk").hidden = true;
    d.disabled = sonra.disabled = false;
  }
});

// ─── açılış ──────────────────────────────────────────────────────

/** Yalnızca faturayı çizer; mail eki olan PDF bu sayfadan üretilir. */
async function yalnizFatura(no) {
  document.body.classList.add("yalniz");
  const [b] = await Promise.all([cagir("/api/belge/" + encodeURIComponent(no)), ayarlariYukle()]);
  $("#yuzey").innerHTML = kagit(b.icerik, {
    faturaNo: b.belge_no, tarih: isoTr(belgeGunu(b)), ettn: b.ettn,
    dipnot: `e-Arşiv izni kapsamında elektronik ortamda iletilmiştir. Resmî fatura: ${b.resmi_adres}`,
  });
  // PDF'in başlığı olur; sunucu çizimin tamamlandığını buradan anlar.
  document.title = b.belge_no;
}

(async () => {
  const yalniz = new URLSearchParams(location.search).get("belge");
  if (yalniz) { yalnizFatura(yalniz); return; }
  masayiCiz();
  try {
    const a = await ayarlariYukle();
    guncellemeyeBak();
    if (a.eksik_ayarlar.length) {
      durum.ilkYukleme = false;
      siparisleriCiz();
      masayiCiz();
      ayarlariAc();
      mesaj("Başlamak için şunları doldur: " + a.eksik_ayarlar.join(", "), "uyari");
      return;
    }
  } catch (h) { mesaj(h.message, "hata"); }
  yenile();
})();
