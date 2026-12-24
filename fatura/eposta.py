"""Kesilen faturayı müşteriye e-postayla gönderir.

Resmî (imzalı) PDF e-Faturam'dan otomatik alınamıyor: herkese açık fatura
sayfası robot doğrulaması istiyor. Bu yüzden maile faturanın uygulamadaki
görünümü PDF olarak eklenir, resmî faturanın bağlantısı da yazılır.

PDF'i Windows ile gelen Edge, uygulamanın kendi fatura sayfasını görünmez
açıp yazdırarak üretir; ekrandaki kâğıtla PDF hep aynı kalır.
"""

from __future__ import annotations

import base64
import os
import re
import shutil
import smtplib
import ssl
import subprocess
import tempfile
import threading
import time
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from html import escape
from pathlib import Path

from . import config
from .gunluk import kayit

PORT = 465
GECICI_ONEK = "magicland-fatura-"


class EpostaHatasi(RuntimeError):
    pass


def hazir_mi() -> bool:
    a = config.ayarlar()
    return bool(a.get("eposta_adresi") and a.get("eposta_sifre") and a.get("eposta_sunucu"))


def adres_gecerli(adres: str) -> bool:
    return bool(re.fullmatch(r"[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+", adres or ""))


def _edge_yolu() -> str:
    for kok in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        yol = Path(os.getenv(kok) or ".") / "Microsoft/Edge/Application/msedge.exe"
        if yol.exists():
            return str(yol)
    yol = shutil.which("msedge")
    if not yol:
        raise EpostaHatasi("Fatura PDF'i hazırlanamadı: Microsoft Edge bulunamadı.")
    return yol


def pdf_uret(sayfa: str, belge_no: str, bekleme: float = 90.0) -> bytes:
    """Fatura sayfasını PDF'e çevirir.

    Edge'in kapanması beklenmez: işi arka plandaki bir sürece devredip hemen
    kapanabiliyor, PDF saniyeler sonra geliyor. Çıktısı da dinlenmiyor; o
    süreç yaşadıkça okuma bitmiyordu. Onun yerine dosyanın tamamlanması
    beklenir (Edge'in ilk açılışı bir dakikayı bulabiliyor).

    Sayfa fatura çizilince başlığını belge numarası yapar; numara PDF'in
    başlığında yoksa çizim yarım kalmıştır, boş kâğıt gönderilmez.
    """
    klasor = Path(tempfile.mkdtemp(prefix=GECICI_ONEK))
    hedef = klasor / "fatura.pdf"
    icerik = b""
    try:
        subprocess.Popen(
            [_edge_yolu(), "--headless=new", "--disable-gpu", "--no-first-run",
             "--no-pdf-header-footer", "--virtual-time-budget=8000",
             f"--user-data-dir={klasor / 'profil'}", f"--print-to-pdf={hedef}", sayfa],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        son = time.monotonic() + bekleme
        while time.monotonic() < son:
            try:
                icerik = hedef.read_bytes()
            except OSError:  # henüz yok ya da yazılıyor
                icerik = b""
            if icerik.rstrip().endswith(b"%%EOF"):
                break
            time.sleep(0.2)
    except OSError as hata:
        kayit.error("%s pdf uretilemedi: %r", belge_no, hata)
        raise EpostaHatasi("Fatura PDF'i hazırlanamadı. Yeniden dene.")
    finally:
        # Edge kapanana kadar profil klasörü kilitli kalabiliyor.
        threading.Thread(target=_klasoru_sil, args=(klasor,), daemon=True).start()
    if not icerik.rstrip().endswith(b"%%EOF") or (
        belge_no.encode() not in icerik and belge_no.encode("utf-16-be") not in icerik
    ):
        kayit.error("%s pdf'i tamamlanmadi (%d bayt)", belge_no, len(icerik))
        raise EpostaHatasi("Fatura PDF'i hazırlanamadı. Yeniden dene.")
    return icerik


def artiklari_temizle() -> None:
    """Uygulama PDF'ten hemen sonra kapandıysa kalan geçici klasörleri siler."""
    kalanlar = list(Path(tempfile.gettempdir()).glob(GECICI_ONEK + "*"))
    if kalanlar:
        _edge_surecini_kapat(GECICI_ONEK)
    for klasor in kalanlar:
        shutil.rmtree(klasor, ignore_errors=True)


def _edge_surecini_kapat(iz: str) -> None:
    """PDF için açtığımız Edge'den arkada kalan süreçleri kapatır.

    Yalnızca komut satırında bizim geçici klasörümüz geçenler; kullanıcının
    açık Edge pencerelerine dokunmaz.
    """
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command",
             "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | "
             f"Where-Object {{ $_.CommandLine -like '*{iz}*' }} | "
             "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired) as hata:
        kayit.warning("edge sureci kapatilamadi: %r", hata)


def _klasoru_sil(klasor: Path) -> None:
    _edge_surecini_kapat(klasor.name)
    for _ in range(20):
        shutil.rmtree(klasor, ignore_errors=True)
        if not klasor.exists():
            return
        time.sleep(1)


def _gonder(mesaj: EmailMessage) -> None:
    a = config.ayarlar()
    if not hazir_mi():
        raise EpostaHatasi("Ayarlar'da e-posta adresi ve şifresi eksik.")
    mesaj["From"] = formataddr((config.MAGAZA_ADI, a["eposta_adresi"]))
    mesaj["Date"] = formatdate(localtime=True)
    mesaj["Message-ID"] = make_msgid(domain=a["eposta_adresi"].split("@")[-1])
    try:
        with smtplib.SMTP_SSL(a["eposta_sunucu"], PORT, timeout=30,
                              context=ssl.create_default_context()) as sunucu:
            sunucu.login(a["eposta_adresi"], a["eposta_sifre"])
            sunucu.send_message(mesaj)
    except smtplib.SMTPAuthenticationError:
        raise EpostaHatasi("E-posta adresi ya da şifresi kabul edilmedi. Ayarlar'dan kontrol et.")
    except smtplib.SMTPRecipientsRefused:
        raise EpostaHatasi("Müşterinin e-posta adresi kabul edilmedi.")
    except (OSError, smtplib.SMTPException) as hata:
        kayit.warning("mail gonderilemedi: %s", type(hata).__name__)
        raise EpostaHatasi("Mail gönderilemedi. İnternetini ve mail sunucusunu kontrol et.")


def _logo() -> bytes:
    return (config.kaynak_klasoru() / "static" / "mail_logo.png").read_bytes()


def logo_verisi() -> str:
    """Önizleme çerçevesi dışarıdan resim yükleyemediği için logo gömülü verilir."""
    return "data:image/png;base64," + base64.b64encode(_logo()).decode()


def _doldur(sablon: str, ad: str, siparis: str) -> str:
    """{ad} ve {siparis} yerlerini doldurur; ad yoksa "Merhaba ," kalmasın."""
    if not ad:
        sablon = sablon.replace(" {ad}", "").replace("{ad}", "")
    return sablon.replace("{ad}", ad).replace("{siparis}", siparis).strip()


def fatura_icerigi(belge: dict, resmi_adres: str, logo: str,
                   konu: str = "", metin: str = "") -> dict:
    """Mailin konusunu, düz metnini ve HTML'ini hazırlar.

    Önizleme de gönderim de bunu kullanır; ekranda görülen neyse o gider.
    HTML tablo düzeninde ve stilleri satır içinde: mail programlarının çoğu
    (Outlook, Gmail) modern CSS'i ve <style> bloklarını yok sayıyor.
    """
    a = config.ayarlar()
    alici = belge["icerik"]["alici"]
    # "Sen" diliyle yazıldığı için soyadı kullanılmıyor: "Merhaba Ayşe".
    ad = (alici.get("unvan") or alici.get("ad") or alici.get("soyad") or "").strip()
    siparis = belge["siparis_no"].lstrip("#")
    tutar = f"{float(belge['tutar']):,.2f}".translate(str.maketrans(",.", ".,"))
    konu = _doldur(konu or a.get("eposta_konu") or config.ALANLAR["eposta_konu"][1], ad, siparis)
    metin = _doldur(metin or a.get("eposta_metin") or config.ALANLAR["eposta_metin"][1], ad, siparis)
    bilgiler = [("Sipariş no", siparis), ("Fatura no", belge["belge_no"]), ("Tutar", f"{tutar} TL")]
    site = config.SITE_ADRESI

    paragraflar = "".join(
        f'<p style="margin:0 0 14px">{escape(p).replace(chr(10), "<br>")}</p>'
        for p in re.split(r"\n\s*\n", metin.replace("\r", "")) if p.strip()
    )
    satirlar = "".join(
        f'<tr><td style="padding:9px 0;border-bottom:1px solid #e6e2f3;color:#645f7a">{b}</td>'
        f'<td align="right" style="padding:9px 0;border-bottom:1px solid #e6e2f3;font-weight:600">{escape(d)}</td></tr>'
        for b, d in bilgiler
    )
    html = f"""<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light"><title>{escape(konu)}</title></head>
<body style="margin:0;padding:0;background:#f3f0fb">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f0fb"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#ffffff;border-radius:10px;font:16px/1.55 'Segoe UI',Arial,sans-serif;color:#141a33">
<tr><td style="padding:30px 34px 6px"><img src="{logo}" width="210" alt="{escape(config.MAGAZA_ADI)}" style="display:block;border:0;width:210px;height:auto"></td></tr>
<tr><td style="padding:18px 34px 4px">{paragraflar}</td></tr>
<tr><td style="padding:4px 34px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:15px;color:#141a33">{satirlar}</table></td></tr>
<tr><td style="padding:24px 34px 30px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#6a45d1;border-radius:7px">
<a href="{escape(resmi_adres)}" style="display:inline-block;padding:12px 22px;color:#ffffff;text-decoration:none;font-weight:600">Resmî faturayı görüntüle</a></td></tr></table></td></tr>
</table>
<p style="margin:18px 0 0;font:13px/1.5 'Segoe UI',Arial,sans-serif;color:#645f7a">Bir sorun olursa bu maili yanıtlayabilirsin.<br>
<a href="{escape(site)}" style="color:#5a37bd">{escape(re.sub(r"^https?://", "", site))}</a></p>
</td></tr></table></body></html>"""
    duz = (
        metin + "\n\n" + "\n".join(f"{b}: {d}" for b, d in bilgiler)
        + f"\n\nResmî faturayı görüntüle: {resmi_adres}\n\n{config.MAGAZA_ADI}\n{site}\n"
    )
    return {"konu": re.sub(r"\s+", " ", konu), "duz": duz, "html": html}


def fatura_maili(belge: dict, resmi_adres: str, pdf: bytes | None) -> EmailMessage:
    icerik = fatura_icerigi(belge, resmi_adres, "cid:logo")
    mesaj = EmailMessage()
    mesaj["To"] = belge["icerik"]["alici"]["eposta"]
    mesaj["Subject"] = icerik["konu"]
    mesaj.set_content(icerik["duz"])
    mesaj.add_alternative(icerik["html"], subtype="html")
    # Logo mailin içinde gider; uzaktan yüklenen resimleri çoğu program engelliyor.
    mesaj.get_payload()[1].add_related(
        _logo(), maintype="image", subtype="png", cid="<logo>",
    )
    if pdf:
        mesaj.add_attachment(pdf, maintype="application", subtype="pdf",
                             filename=f"{belge['belge_no']}.pdf")
    return mesaj


def deneme_gonder(belge: dict, resmi_adres: str, sayfa: str) -> str:
    """Müşteriye gidecek mailin aynısını kullanıcının kendi adresine atar."""
    adres = config.ayarlar().get("eposta_adresi", "")
    if not hazir_mi():
        raise EpostaHatasi("Ayarlar'da e-posta adresi ve şifresi eksik.")
    mesaj = fatura_maili(belge, resmi_adres, pdf_uret(sayfa, belge["belge_no"]) if sayfa else None)
    mesaj.replace_header("To", adres)
    mesaj.replace_header("Subject", "Deneme: " + mesaj["Subject"])
    _gonder(mesaj)
    return adres


def faturayi_gonder(belge: dict, resmi_adres: str, sayfa: str) -> None:
    _gonder(fatura_maili(belge, resmi_adres, pdf_uret(sayfa, belge["belge_no"])))
