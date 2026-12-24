"""Para hesabı, internet satışı bilgileri ve numara sayacı testleri.

    .venv\\Scripts\\python.exe -m unittest test_hesap

Ağa çıkmaz, gerçek veritabanına ve ayarlara dokunmaz.
"""

import tempfile
import threading
import unittest
from decimal import Decimal
from pathlib import Path
from unittest import mock
from xml.etree import ElementTree as ET

from fatura import config, depo, eposta, guncelleme, ubl
from fatura.donustur import siparisi_faturaya_cevir

CBC = "{urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2}"
CAC = "{urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2}"


def tl(tutar):
    return {"shopMoney": {"amount": str(tutar)}}


def siparis(kalemler, toplam, kargo="0", **ek):
    """kalemler: (ad, adet, kalan adet, satır toplamı, indirim)"""
    return {
        "id": "gid://1", "name": "#1", "createdAt": "2026-11-30T21:30:00Z",
        "currentTotalPriceSet": tl(toplam),
        "shippingLines": {"nodes": [{"discountedPriceSet": tl(kargo)}]},
        "billingAddress": {"firstName": "Ali", "lastName": "Veli", "address1": "Cad. 1",
                           "city": "Milas", "zip": "48200"},
        "lineItems": {"nodes": [
            {"name": ad, "quantity": n, "currentQuantity": kalan, "originalTotalSet": tl(t),
             "discountAllocations": [{"allocatedAmountSet": tl(ind)}]}
            for ad, n, kalan, t, ind in kalemler]},
        **ek,
    }


class Hesap(unittest.TestCase):
    def setUp(self):
        for ad, deger in {"KDV_ORANI": 20, "KARGO_AYRI": True, "SITE_ADRESI": "https://ornek.com",
                          "KARGO_UNVAN": "", "KARGO_VKN": ""}.items():
            yama = mock.patch.object(config, ad, deger)
            yama.start()
            self.addCleanup(yama.stop)

    def tutarli(self, f):
        for k in f.kalemler:
            self.assertEqual(k.birim_fiyat * k.miktar, k.matrah)
        self.assertEqual(f.matrah + f.kdv, f.toplam)
        self.assertLessEqual(abs(f.sapma), Decimal("0.05"))

    def test_indirim_ve_kargo(self):
        f = siparisi_faturaya_cevir(siparis(
            [("A", 1, 1, "329.99", "33.00"), ("B", 1, 1, "219.99", "21.99")], "584.99", "90.00"))
        self.tutarli(f)
        self.assertEqual(f.toplam, Decimal("584.99"))
        self.assertEqual(f.kdv, Decimal("97.50"))
        self.assertEqual([(k.ad, k.dahil) for k in f.kalemler][-1], ("Kargo Bedeli", Decimal("90.00")))

    def test_kargo_istenirse_dagitilir(self):
        f = siparisi_faturaya_cevir(siparis([("A", 1, 1, "120", "0")], "210", "90"), kargo_ayri=False)
        self.tutarli(f)
        self.assertEqual([k.ad for k in f.kalemler], ["A"])

    def test_kismi_iade(self):
        self.tutarli(siparisi_faturaya_cevir(siparis([("A", 3, 2, "300.00", "0")], "200.00")))

    def test_bedelsiz_urunde_kargo_bir_kez_yazilir(self):
        for ayri in (True, False):
            self.tutarli(siparisi_faturaya_cevir(siparis(
                [("A", 1, 1, "100", "100"), ("B", 1, 1, "50", "50")], "90.00", "90.00"), kargo_ayri=ayri))

    def test_gece_siparisi_turkiye_gunune_yazilir(self):
        f = siparisi_faturaya_cevir(siparis([("A", 1, 1, "120", "0")], "120"))
        self.assertEqual(f.tarih, "01/12/2026")
        self.assertEqual((f.alici.sehir, f.alici.ilce), ("Muğla", "Milas"))

    def test_internet_satisi_bilgileri_xmlde(self):
        f = siparisi_faturaya_cevir(siparis(
            [("A & B", 1, 1, "120", "0")], "120",
            transactions=[{"kind": "SALE", "status": "SUCCESS", "gateway": "iyzico - Kredi ve Banka Kartları",
                           "processedAt": "2026-11-30T21:31:00Z"}],
            fulfillments=[{"status": "SUCCESS", "createdAt": "2026-12-03T09:00:00Z",
                           "trackingInfo": [{"company": "Other", "url": "https://hepsijet.com/x"}]}]))
        kok = ET.fromstring(ubl.ubl_fatura(f, ubl.Satici("1" * 11, "A", "B"), "MGL2026000000001"))
        notlar = [n.text for n in kok.findall(CBC + "Note")]
        self.assertEqual(notlar[1], "Bu satış internet üzerinden yapılmıştır.")
        self.assertEqual(notlar[2], (
            "İnternet Sitesi:https://ornek.com | Ödeme Tarihi: 01.12.2026 | "
            "Ödeme Tipi: KREDIKARTI/BANKAKARTI | Kargo Tarihi: 03.12.2026 | "
            "Kargo Firması: D FAST DAĞITIM HİZMETLERİ VE LOJİSTİK A.Ş. | Kargo Firması VKN: 2650701090"))
        self.assertEqual(kok.find(f"{CAC}LegalMonetaryTotal/{CBC}PayableAmount").text, "120.00")

    def test_sirkete_vergi_numarasiz_kesilmez(self):
        s = siparis([("A", 1, 1, "120", "0")], "120")
        s["billingAddress"]["company"] = "Örnek Ltd."
        f = siparisi_faturaya_cevir(s)
        self.assertEqual(f.eksikler, ["vergi numarası", "vergi dairesi"])
        f.alici.vkn_tckn, f.alici.vergi_dairesi = "1234567890", "Bornova"
        self.assertEqual(f.eksikler, [])


class Kayit(unittest.TestCase):
    def setUp(self):
        klasor = tempfile.TemporaryDirectory()
        self.addCleanup(klasor.cleanup)
        for hedef, ad, deger in ((config, "VERITABANI", Path(klasor.name) / "fatura.db"),
                                 (depo, "_eski_sira", lambda: 0)):
            yama = mock.patch.object(hedef, ad, deger)
            yama.start()
            self.addCleanup(yama.stop)
        depo.hazirla()

    def uret(self, siparis_id, yaz=lambda no: (no + ".xml", "<x/>")):
        return depo.belge_uret("MGL", 2026, siparis_id, "#1", "ettn", "10.00", "2026-12-01",
                               yaz, icerik={"toplam": "10.00"})["belge_no"]

    def test_numara_tekrar_etmez_ve_hata_numara_harcamaz(self):
        self.assertEqual(self.uret("a"), "MGL2026000000001")
        with self.assertRaises(OSError):
            self.uret("b", yaz=mock.Mock(side_effect=OSError))
        self.assertEqual(self.uret("b"), "MGL2026000000002")
        depo.geri_al("b")
        self.assertEqual(self.uret("b"), "MGL2026000000003")

    def test_icerik_ve_xml_saklanir_uzerine_yazilmaz(self):
        no = self.uret("a")
        depo.icerik_tamamla(no, {"toplam": "99"})
        belge = depo.belge_getir(no)
        self.assertEqual((belge["icerik"], belge["xml"]), ({"toplam": "10.00"}, "<x/>"))

    def test_gunluk_yedek(self):
        self.uret("a")
        depo.yedekle()
        yedekler = list((config.VERITABANI.parent / "yedek" / "gunluk").glob("*.db"))
        self.assertEqual(len(yedekler), 1)
        with mock.patch.object(config, "VERITABANI", yedekler[0]):
            self.assertEqual(len(depo.belgeler()), 1)


class Mail(unittest.TestCase):
    BELGE = {"belge_no": "MGL2026000000001", "siparis_no": "#1267", "tutar": "1584.99",
             "icerik": {"alici": {"ad": "Ali <b>", "soyad": "Veli", "eposta": "ali@ornek.com"}}}

    def test_mail_icerigi(self):
        m = eposta.fatura_maili(self.BELGE, "https://ornek.com/f", b"%PDF")
        self.assertEqual((m["To"], m["Subject"]), ("ali@ornek.com", "1267 numaralı siparişinin faturası"))
        self.assertIn("1.584,99 TL", m.get_body(("plain",)).get_content())
        self.assertIn("Ali &lt;b&gt;", m.get_body(("html",)).get_content())
        self.assertEqual([e.get_filename() for e in m.iter_attachments()], ["MGL2026000000001.pdf"])
        self.assertIn("Content-ID: <logo>", m.as_string())

    def test_kendi_metni(self):
        hazirla = lambda belge, metin: eposta.fatura_icerigi(belge, "x", "y", "Fatura\n{siparis}", metin)
        i = hazirla(self.BELGE, "Selam {ad}!\n\nİkinci satır")
        self.assertEqual(i["konu"], "Fatura 1267")
        self.assertTrue(i["duz"].startswith("Selam Ali <b>!\n\nİkinci satır"))
        adsiz = {**self.BELGE, "icerik": {"alici": {"eposta": "a@b.com"}}}
        self.assertTrue(hazirla(adsiz, "Merhaba {ad},")["duz"].startswith("Merhaba,"))

    def test_pdf_edge_kapandiktan_sonra_gelse_de_beklenir(self):
        def edge(komut, **_):
            hedef = Path(next(k for k in komut if k.startswith("--print-to-pdf=")).split("=", 1)[1])
            threading.Timer(0.1, hedef.write_bytes, [b"%PDF MGL1 yarim"]).start()
            threading.Timer(0.6, hedef.write_bytes, [b"%PDF MGL1 tamam\n%%EOF\n"]).start()
        with mock.patch.object(eposta, "_edge_yolu", lambda: "edge"), \
                mock.patch.object(eposta, "_edge_surecini_kapat"), \
                mock.patch.object(eposta.subprocess, "Popen", edge):
            self.assertIn(b"tamam", eposta.pdf_uret("x", "MGL1", bekleme=5))
            with self.assertRaises(eposta.EpostaHatasi):
                eposta.pdf_uret("x", "BASKA", bekleme=2)

    def test_adres_denetimi(self):
        self.assertTrue(eposta.adres_gecerli("a.b@c.com"))
        for kotu in ("", None, "ab", "a@b", "a@b.com, c@d.com", "a@b.com\nBcc: x@y.com"):
            self.assertFalse(eposta.adres_gecerli(kotu))


class Guncelleme(unittest.TestCase):
    def sor(self, **yanit):
        with mock.patch.object(guncelleme.httpx, "get", **yanit), mock.patch.object(config, "SURUM", "1.9.0"):
            return guncelleme.guncelleme_kontrol()

    def test_sorulamazsa_guncel_denmez(self):
        self.assertTrue(self.sor(side_effect=guncelleme.httpx.ConnectError("x"))["denetlenemedi"])
        self.assertTrue(self.sor(return_value=mock.Mock(status_code=403))["denetlenemedi"])

    def test_iki_haneli_surum(self):
        yanit = lambda etiket: mock.Mock(status_code=200, json=lambda: {"tag_name": etiket})
        self.assertTrue(self.sor(return_value=yanit("v1.10.0"))["var"])
        ayni = self.sor(return_value=yanit("v1.9.0"))
        self.assertFalse(ayni["var"] or ayni.get("denetlenemedi"))


if __name__ == "__main__":
    unittest.main()
