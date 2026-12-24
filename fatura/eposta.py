"""Kesilen faturayı müşteriye e-postayla gönderir.

Resmî (imzalı) PDF e-Faturam'dan otomatik alınamıyor: herkese açık fatura
sayfası robot doğrulaması istiyor. Bu yüzden maile faturanın uygulamadaki
görünümü PDF olarak eklenir, resmî faturanın bağlantısı da yazılır.

PDF'i Windows ile gelen Edge, uygulamanın kendi fatura sayfasını görünmez
açıp yazdırarak üretir; ekrandaki kâğıtla PDF hep aynı kalır.
"""

from __future__ import annotations

import os
import re
import shutil
import smtplib
import ssl
import subprocess
import tempfile
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from html import escape
from pathlib import Path

from . import config
from .gunluk import kayit

PORT = 465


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


def pdf_uret(sayfa: str, belge_no: str) -> bytes:
    """Fatura sayfasını PDF'e çevirir.

    Sayfa fatura çizilince başlığını belge numarası yapar; numara PDF'in
    başlığında yoksa çizim yarım kalmıştır, boş kâğıt gönderilmez.
    """
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as gecici:
        hedef = Path(gecici) / "fatura.pdf"
        try:
            subprocess.run(
                [_edge_yolu(), "--headless=new", "--disable-gpu", "--no-first-run",
                 "--no-pdf-header-footer", "--virtual-time-budget=8000",
                 f"--user-data-dir={Path(gecici) / 'profil'}",
                 f"--print-to-pdf={hedef}", sayfa],
                timeout=60, capture_output=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            icerik = hedef.read_bytes()
        except (OSError, subprocess.TimeoutExpired) as hata:
            kayit.error("%s pdf uretilemedi: %r", belge_no, hata)
            raise EpostaHatasi("Fatura PDF'i hazırlanamadı. Yeniden dene.")
    if belge_no.encode() not in icerik and belge_no.encode("utf-16-be") not in icerik:
        kayit.error("%s pdf'i bos cikti (%d bayt)", belge_no, len(icerik))
        raise EpostaHatasi("Fatura PDF'i hazırlanamadı. Yeniden dene.")
    return icerik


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


def deneme_gonder() -> str:
    """Kullanıcının kendi adresine kısa bir deneme maili atar."""
    adres = config.ayarlar().get("eposta_adresi", "")
    mesaj = EmailMessage()
    mesaj["To"] = adres
    mesaj["Subject"] = "Magicland Fatura deneme maili"
    mesaj.set_content("Mail ayarların çalışıyor. Faturalar müşterilere bu adresten gidecek.")
    _gonder(mesaj)
    return adres


def fatura_maili(belge: dict, resmi_adres: str, pdf: bytes) -> EmailMessage:
    alici = belge["icerik"]["alici"]
    ad = (alici.get("unvan") or f"{alici.get('ad', '')} {alici.get('soyad', '')}").strip()
    siparis = belge["siparis_no"].lstrip("#")
    tutar = f"{float(belge['tutar']):,.2f}".translate(str.maketrans(",.", ".,"))
    satirlar = [
        f"Merhaba {ad}," if ad else "Merhaba,",
        f"{siparis} numaralı siparişinizin e-Arşiv faturası ekte. Bizi tercih ettiğiniz için teşekkür ederiz.",
    ]
    bilgiler = [("Fatura no", belge["belge_no"]), ("Tutar", f"{tutar} TL")]

    mesaj = EmailMessage()
    mesaj["To"] = alici["eposta"]
    mesaj["Subject"] = f"{siparis} numaralı siparişinizin faturası"
    mesaj.set_content(
        "\n\n".join(satirlar) + "\n\n" + "\n".join(f"{b}: {d}" for b, d in bilgiler)
        + f"\n\nResmî faturayı görüntüle: {resmi_adres}\n\n{config.MAGAZA_ADI}\n{config.SITE_ADRESI}\n"
    )
    mesaj.add_alternative(
        '<div style="font:15px/1.55 Segoe UI,Arial,sans-serif;color:#1b2423;max-width:520px">'
        + "".join(f"<p>{escape(s)}</p>" for s in satirlar)
        + '<table style="border-collapse:collapse;margin:18px 0">'
        + "".join(f'<tr><td style="padding:3px 22px 3px 0;color:#5d6866">{b}</td>'
                  f"<td><b>{escape(d)}</b></td></tr>" for b, d in bilgiler)
        + f'</table><p><a href="{escape(resmi_adres)}" style="display:inline-block;padding:11px 18px;'
        'background:#0b6b62;color:#fff;border-radius:6px;text-decoration:none;font-weight:600">'
        "Resmî faturayı görüntüle</a></p>"
        f'<p style="color:#5d6866">{escape(config.MAGAZA_ADI)}<br>'
        f'<a href="{escape(config.SITE_ADRESI)}" style="color:#0b6b62">{escape(config.SITE_ADRESI)}</a></p></div>',
        subtype="html",
    )
    mesaj.add_attachment(pdf, maintype="application", subtype="pdf",
                         filename=f"{belge['belge_no']}.pdf")
    return mesaj


def faturayi_gonder(belge: dict, resmi_adres: str, sayfa: str) -> None:
    _gonder(fatura_maili(belge, resmi_adres, pdf_uret(sayfa, belge["belge_no"])))
