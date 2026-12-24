"""Ayarlar.

Ayarlar iki kaynaktan gelebilir:

1. `ayarlar.json` — uygulamanın kendi ayarlar ekranından yazılır. Asıl kaynak
   budur; kullanıcı dosya kurcalamaz.
2. `.env` — eski/geliştirici akışı. `ayarlar.json` yoksa bir kereliğine
   buradan okunup devralınır, böylece mevcut kurulumlar bozulmaz.

Modül düzeyindeki BÜYÜK_HARF adlar geri uyumluluk için duruyor;
`yeniden_yukle()` onları yerinde tazeliyor, dolayısıyla ayarlar ekranından
kaydetmek uygulamayı yeniden başlatmayı gerektirmiyor.
"""

from __future__ import annotations

import io
import json
import os
import sys
from datetime import timedelta, timezone
from pathlib import Path

from dotenv import dotenv_values

KOK = Path(__file__).resolve().parent.parent

SURUM = "1.10.2"
UYGULAMA_ADI = "Magicland Fatura"
MAGAZA_ADI = "Magicland 3D"
GITHUB_DEPO = "Icepun/shopify-earsiv-fatura"

# Shopify emekli sürüme gelen isteği sessizce en eski desteklenen sürümle
# yanıtlıyor (2025-07 istenirken 2025-10 dönüyordu); davranış haber vermeden
# değişmesin diye sürüm güncel tutulmalı. Yanıt başlığı: x-shopify-api-version.
SHOPIFY_API_SURUMU = "2026-10"
ETIKET = "faturalandi"
NIHAI_TUKETICI_TCKN = "11111111111"

# Shopify zamanları UTC verir; fatura tarihi ve tarih filtresi Türkiye
# saatiyle olmalı. Türkiye 2016'dan beri yıl boyu UTC+3, yaz saati yok.
TURKIYE = timezone(timedelta(hours=3))

# Ayar adı -> (.env karşılığı, varsayılan)
ALANLAR: dict[str, tuple[str, object]] = {
    "shopify_magaza":          ("SHOPIFY_STORE", ""),
    "shopify_istemci_kimligi": ("SHOPIFY_ISTEMCI_KIMLIGI", ""),
    "shopify_gizli_anahtar":   ("SHOPIFY_GIZLI_ANAHTAR", ""),
    "shopify_token":           ("SHOPIFY_TOKEN", ""),
    "gib_kullanici_kodu":      ("GIB_KULLANICI_KODU", ""),
    "gib_sifre":               ("GIB_SIFRE", ""),
    "gib_test_modu":           ("GIB_TEST_MODU", True),
    "kdv_orani":               ("KDV_ORANI", 20),
    # 1.9.0'a kadar kargo ürün satırlarına dağıtılıyordu ("kargoyu_dagit").
    # Ad bilerek değişti: eski kurulumlar da yeni düzene geçsin.
    "kargo_ayri":              ("KARGO_AYRI", True),
    "fatura_notu":             ("FATURA_NOTU", ""),
    "baslangic_tarihi":        ("BASLANGIC_TARIHI", ""),
    # İnternet satışı bilgileri: faturaya yazılması zorunlu (509 sayılı tebliğ,
    # IV.2.4.5). Kargo firması gönderinin takip bağlantısından tanınıyor;
    # buradaki değer yalnızca tanınmayan gönderiler için yedek.
    "site_adresi":             ("SITE_ADRESI", "https://magicland3d.com"),
    "kargo_unvan":             ("KARGO_UNVAN", ""),
    "kargo_vkn":               ("KARGO_VKN", ""),
    # Kesilen faturayı müşteriye gönderen posta kutusu (bkz. eposta.py)
    "eposta_adresi":           ("EPOSTA_ADRESI", "info@magicland3d.com"),
    "eposta_sifre":            ("EPOSTA_SIFRE", ""),
    "eposta_sunucu":           ("EPOSTA_SUNUCU", "smtp.hostinger.com"),
    # {ad} ve {siparis} gönderirken müşterinin adı ve sipariş numarası olur.
    "eposta_konu":             ("EPOSTA_KONU", "{siparis} numaralı siparişinin faturası"),
    "eposta_metin":            ("EPOSTA_METIN",
                                "Merhaba {ad},\n\n"
                                "{siparis} numaralı siparişinin faturası ekte. "
                                "Bizi tercih ettiğin için teşekkür ederiz."),
    # ── Hepsiburada e-Faturam XML üretimi ──
    # Fatura numarası seri + yıl + 9 hane: MGL2026000000001
    "fatura_seri":             ("FATURA_SERI", "MGL"),
    # Asıl sayaç veritabanında (depo.sayac). Buradaki değer yalnızca yedek:
    # her partiden sonra güncellenir, veritabanı kaybolursa sayaç buradan
    # devam eder.
    "fatura_sira":             ("FATURA_SIRA", 0),
    # Faturayı kesen (mükellef) bilgileri — örnek faturadan alındı
    "satici_tckn":             ("SATICI_TCKN", ""),
    "satici_ad":               ("SATICI_AD", ""),
    "satici_soyad":            ("SATICI_SOYAD", ""),
    "satici_unvan":            ("SATICI_UNVAN", ""),
    "satici_vergi_dairesi":    ("SATICI_VERGI_DAIRESI", ""),
    "satici_mahalle":          ("SATICI_MAHALLE", ""),
    "satici_bina_no":          ("SATICI_BINA_NO", ""),
    "satici_kapi_no":          ("SATICI_KAPI_NO", ""),
    "satici_ilce":             ("SATICI_ILCE", ""),
    "satici_il":               ("SATICI_IL", ""),
    "satici_posta_kodu":       ("SATICI_POSTA_KODU", ""),
    "satici_telefon":          ("SATICI_TELEFON", ""),
    "satici_eposta":           ("SATICI_EPOSTA", ""),
}

# Ayarlar ekranına değeri gönderilmeyen, yalnızca yazılabilen alanlar.
GIZLI_ALANLAR = {
    "shopify_gizli_anahtar", "shopify_token", "gib_sifre", "eposta_sifre",
}

# Boş gelirse ESKİ DEĞERİ KORUNAN alanlar.
#
# Bunlar kimlik bilgileri: boşaltmanın hiçbir geçerli sebebi yok, ama boş bir
# formun kaydedilmesi (ekran dolmadan Kaydet'e basmak, yarım yüklenen sayfa,
# eski bir sekme) hepsini birden siliyordu. Boş değer artık "değiştirme"
# demek; gerçekten silmek isteyen ayar dosyasını elle düzenler.
KORUNAN_ALANLAR = {
    "shopify_magaza", "shopify_istemci_kimligi",
    "satici_tckn", "satici_ad", "satici_soyad", "satici_vergi_dairesi",
    "satici_mahalle", "satici_bina_no", "satici_kapi_no",
    "satici_ilce", "satici_il", "satici_posta_kodu",
    "satici_telefon", "satici_eposta", "fatura_seri", "site_adresi",
    "eposta_adresi", "eposta_sunucu",
} | GIZLI_ALANLAR

_ayarlar: dict = {}


def paketlenmis() -> bool:
    """PyInstaller ile .exe haline getirildi mi?"""
    return getattr(sys, "frozen", False)


def ayar_konumlari() -> list[Path]:
    """Ayarların yazılacağı/aranacağı klasörler, öncelik sırasıyla.

    Tek bir yere güvenmiyoruz: kullanıcının makinesinde `%APPDATA%\\Magicland
    Fatura` içindeki ayar dosyaları zaman zaman görünmez oldu ve uygulama
    ayarları sıfırdan açtı. Defender, OneDrive ve kontrollü klasör erişimi
    kapalıydı; sebep bulunamadı. Bu yüzden ayarlar hem .exe'nin yanına hem
    APPDATA'ya yazılıyor, okurken hangisi sağlamsa o alınıyor.
    """
    konumlar: list[Path] = []
    if paketlenmis():
        # .exe'nin bulunduğu klasör: kurulum yeri, kalıcı ve yazılabilir.
        konumlar.append(Path(sys.executable).resolve().parent)
    else:
        konumlar.append(KOK)
    taban = os.getenv("APPDATA") or os.getenv("LOCALAPPDATA")
    if taban:
        ikincil = Path(taban) / UYGULAMA_ADI
        if ikincil not in konumlar:
            konumlar.append(ikincil)
    return konumlar


def veri_klasoru() -> Path:
    """Veritabanı ve üretilen dosyalar için ana klasör."""
    klasor = ayar_konumlari()[0]
    try:
        klasor.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return klasor


def kaynak_klasoru() -> Path:
    """Paketle birlikte gelen dosyaların (static/) kökü.

    PyInstaller tek dosya modunda paketi geçici bir klasöre açar ve yolunu
    sys._MEIPASS'te bildirir; `__file__` oraya güvenilir biçimde işaret
    etmiyor.
    """
    if paketlenmis():
        return Path(getattr(sys, "_MEIPASS", str(KOK)))
    return KOK


def ayar_dosyasi() -> Path:
    return veri_klasoru() / "ayarlar.json"


def veritabani_dosyalari() -> tuple[Path, Path]:
    """(asıl, eski adlı) veritabanı dosyaları — bkz. _globalleri_tazele."""
    klasor = veri_klasoru()
    return klasor / "fatura.db", klasor / "fatura-test.db"


def _metni_bool(ham, varsayilan: bool) -> bool:
    if isinstance(ham, bool):
        return ham
    if ham is None or str(ham).strip() == "":
        return varsayilan
    return str(ham).strip().lower() in {"1", "true", "evet", "yes", "on"}


def _env_oku() -> dict:
    """.env dosyasını kodlamasından bağımsız okur.

    Windows'ta Not Defteri dosyayı "ANSI" (cp1254) kaydedebiliyor; düz okuma
    UnicodeDecodeError ile patlıyordu.
    """
    yol = KOK / ".env"
    if not yol.exists():
        return {}
    ham = yol.read_bytes()
    for kodlama in ("utf-8-sig", "cp1254", "latin-1"):
        try:
            metin = ham.decode(kodlama)
            break
        except UnicodeDecodeError:
            continue
    else:  # pragma: no cover - latin-1 her baytı çözer
        metin = ham.decode("utf-8", errors="replace")
    okunan = dotenv_values(stream=io.StringIO(metin))
    return {ad: deger for ad, deger in okunan.items() if deger is not None}


def _envden_devral() -> dict:
    env = _env_oku()
    devralinan = {}
    for ad, (env_adi, varsayilan) in ALANLAR.items():
        ham = env.get(env_adi, os.getenv(env_adi))
        if isinstance(varsayilan, bool):
            devralinan[ad] = _metni_bool(ham, varsayilan)
        elif isinstance(varsayilan, int):
            try:
                devralinan[ad] = int(str(ham).strip()) if ham else varsayilan
            except ValueError:
                devralinan[ad] = varsayilan
        else:
            devralinan[ad] = (ham or "").strip()
    return devralinan


def yeniden_yukle() -> dict:
    """Ayarları diskten okur ve modül değişkenlerini tazeler."""
    global _ayarlar

    adaylar = []
    for klasor in ayar_konumlari():
        adaylar.append(klasor / "ayarlar.json")
        adaylar.append(klasor / "ayarlar.yedek.json")

    kayitli = None
    for aday in adaylar:
        try:
            if not aday.exists():
                continue
            okunan = json.loads(aday.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            continue
        if not isinstance(okunan, dict):
            continue
        # Dolu bir takım bulunca dururuz; boş/anlamsız bir dosya yüzünden
        # her şeyi sıfırlamıyoruz, diğer konumlara bakmaya devam ediyoruz.
        if okunan.get("shopify_magaza"):
            kayitli = okunan
            break
        if kayitli is None:
            kayitli = okunan

    if kayitli is not None:
        temel = {ad: varsayilan for ad, (_, varsayilan) in ALANLAR.items()}
        temel.update({ad: d for ad, d in kayitli.items() if ad in ALANLAR})
        _ayarlar = temel
    else:
        # İlk açılış: varsa .env'den devral, yoksa varsayılanlarla başla.
        _ayarlar = _envden_devral()

    _globalleri_tazele()
    return dict(_ayarlar)


def kaydet(yeni: dict) -> dict:
    """Ayarları diske yazar. Boş bırakılan gizli alanlar korunur."""
    guncel = dict(_ayarlar)
    for ad, (_, varsayilan) in ALANLAR.items():
        if ad not in yeni:
            continue
        deger = yeni[ad]
        if ad in KORUNAN_ALANLAR and (deger is None or str(deger).strip() == ""):
            # Boş gelen kimlik alanı "değiştirme" demek (bkz. KORUNAN_ALANLAR).
            continue
        if isinstance(varsayilan, bool):
            guncel[ad] = _metni_bool(deger, varsayilan)
        elif isinstance(varsayilan, int):
            try:
                guncel[ad] = int(str(deger).strip())
            except (ValueError, AttributeError):
                guncel[ad] = varsayilan
        else:
            guncel[ad] = str(deger).strip()

    metin = json.dumps(guncel, ensure_ascii=False, indent=2)
    dolu = bool(guncel.get("shopify_magaza"))

    # Her konuma yazıyoruz (bkz. ayar_konumlari): biri kaybolursa diğerinden
    # geri geliyor. Önce geçici dosyaya yazıp yerine koyuyoruz ki yazma
    # yarıda kesilirse bozuk dosya kalmasın.
    for klasor in ayar_konumlari():
        try:
            klasor.mkdir(parents=True, exist_ok=True)
            gecici = klasor / "ayarlar.json.yeni"
            gecici.write_text(metin, encoding="utf-8")
            os.replace(gecici, klasor / "ayarlar.json")
            if dolu:
                (klasor / "ayarlar.yedek.json").write_text(metin, encoding="utf-8")
        except OSError:
            # Bir konum yazılamıyorsa diğerleri yeter; sessizce geç.
            continue

    globals()["_ayarlar"] = guncel
    _globalleri_tazele()
    return dict(guncel)


def ayarlar() -> dict:
    return dict(_ayarlar)


def fatura_serisi() -> str:
    """Belge numarasının başındaki üç harf (MGL2026000000001 -> MGL)."""
    return (_ayarlar.get("fatura_seri") or "MGL").strip().upper()


def tani() -> dict:
    """Ayarların nereden okunduğunu anlatır.

    Ayarlar bazı açılışlarda boş geliyordu ve sebebi buradan görülemedi;
    bu bilgi hem `baslangic.log`'a yazılıyor hem de ayarlar ekranında
    gösteriliyor ki hangi dosyanın okunduğu tartışmasız belli olsun.
    """
    konumlar = []
    for klasor in ayar_konumlari():
        a = klasor / "ayarlar.json"
        y = klasor / "ayarlar.yedek.json"
        konumlar.append({
            "klasor": str(klasor),
            "dosya": a.stat().st_size if a.exists() else 0,
            "yedek": y.stat().st_size if y.exists() else 0,
        })
    return {
        "paketlenmis": paketlenmis(),
        "kullanici": os.getenv("USERNAME") or "",
        "klasor": str(veri_klasoru()),
        "konumlar": konumlar,
        "okunan_magaza": _ayarlar.get("shopify_magaza", ""),
        "okunan_tckn": _ayarlar.get("satici_tckn", ""),
    }


def taniyi_gunlukle() -> None:
    """Her açılışta teşhis satırını dosyaya yazar."""
    try:
        from datetime import datetime

        d = tani()
        yerler = " ".join(
            f"[{k['klasor']}: {k['dosya']}/{k['yedek']}]" for k in d["konumlar"]
        )
        satir = (
            f"{datetime.now():%Y-%m-%d %H:%M:%S} surum={SURUM} "
            f"paketlenmis={d['paketlenmis']} kullanici={d['kullanici']} "
            f"{yerler} magaza={d['okunan_magaza'] or '(BOS)'} "
            f"tckn={d['okunan_tckn'] or '(BOS)'}\n"
        )
        with (veri_klasoru() / "baslangic.log").open("a", encoding="utf-8") as f:
            f.write(satir)
    except Exception:
        pass


def _globalleri_tazele() -> None:
    g = globals()
    a = _ayarlar
    g["SHOPIFY_STORE"] = a.get("shopify_magaza", "")
    g["SHOPIFY_ISTEMCI_KIMLIGI"] = a.get("shopify_istemci_kimligi", "")
    g["SHOPIFY_GIZLI_ANAHTAR"] = a.get("shopify_gizli_anahtar", "")
    g["SHOPIFY_TOKEN"] = a.get("shopify_token", "")
    g["GIB_KULLANICI_KODU"] = a.get("gib_kullanici_kodu", "")
    g["GIB_SIFRE"] = a.get("gib_sifre", "")
    g["GIB_TEST_MODU"] = bool(a.get("gib_test_modu", True))
    g["KDV_ORANI"] = int(a.get("kdv_orani", 20))
    g["KARGO_AYRI"] = bool(a.get("kargo_ayri", True))
    g["FATURA_NOTU"] = a.get("fatura_notu", "")
    g["BASLANGIC_TARIHI"] = a.get("baslangic_tarihi", "")
    g["SITE_ADRESI"] = a.get("site_adresi", "")
    g["KARGO_UNVAN"] = a.get("kargo_unvan", "")
    g["KARGO_VKN"] = a.get("kargo_vkn", "")
    # Kayıtlar `fatura.db`'de. Eskiden test modu açıkken `fatura-test.db`'ye
    # yazılıyordu; test modunun arayüzde düğmesi kalmayınca gerçek kayıtlar
    # o dosyada birikti. `depo.eski_veritabanini_tasi()` onu `fatura.db`
    # adına taşıyor; taşınana kadar eski dosya kullanılmaya devam eder.
    asil, eski = veritabani_dosyalari()
    g["VERITABANI"] = eski if (g["GIB_TEST_MODU"] and eski.exists()) else asil
    g["FATURA_KLASORU"] = veri_klasoru() / "faturalar"


def eksik_ayarlar() -> list[str]:
    """Araç çalışmadan önce doldurulması gereken ayarlar.

    GİB alanları burada aranmıyor: fatura artık Hepsiburada e-Faturam'a XML
    olarak yükleniyor, GİB'e bağlanmıyoruz. Bunlar hâlâ istenseydi temiz bir
    kurulumda ekranda olmayan alanlar için uyarı çıkardı.
    """
    eksik = []
    if not SHOPIFY_STORE:
        eksik.append("Shopify mağaza adresi")
    if not SHOPIFY_TOKEN and not (SHOPIFY_ISTEMCI_KIMLIGI and SHOPIFY_GIZLI_ANAHTAR):
        eksik.append("Shopify istemci kimliği ve gizli anahtarı")
    a = _ayarlar
    if not a.get("satici_tckn"):
        eksik.append("TCKN / VKN")
    if not a.get("satici_vergi_dairesi"):
        eksik.append("vergi dairesi")
    if not (a.get("satici_ad") or a.get("satici_unvan")):
        eksik.append("ad soyad ya da ünvan")
    return eksik


yeniden_yukle()
