# CLAUDE.md — Shopify → GİB e-Arşiv fatura otomasyonu

Bu dosya, projede çalışacak Claude oturumları içindir. Kullanıcı **Türkçe**
konuşuyor; yanıtları Türkçe ver.

## Kullanıcı ve bağlam

- Mağaza: **Magicland 3D** (`magicland-3d.myshopify.com`), Shopify Basic, TRY.
- 3D baskı ürünleri satıyor, ayda ~100 sipariş, ortalama ~640 TL.
- **Şahıs şirketi.** e-Fatura mükellefi *değil* → kestiği belge **e-Arşiv fatura**.
- e-Ticaret için e-Fatura geçiş haddi **500.000 TL** (kendi sitesi ve
  pazaryerleri birlikte). Güncel durumu kullanıcıya sor; kesin hüküm mali
  müşavirin. Depo herkese açık: ciro, müşteri ve kimlik bilgisi yazma.
- **Diğer kanallar bu uygulamada değil:** Trendyol ve Hepsiburada faturayı
  kendisi kesiyor; N11, e-Faturam'ın kendi n11 bağlantısından kesiliyor.
  e-Faturam'ın Shopify bağlantısı denendi, kullanılmıyor: kargoyu %0 KDV ile
  ayrı satır yazıyor, buradan kesilmişleri "Faturalanmadı" gösteriyor.
- Fatura kesme yöntemi: ücretsiz **GİB e-Arşiv Portal**, entegratör yok.

## Amaç

Portalda tek tek form doldurmayı bitirmek. Akış (26.08.2026'dan itibaren):
siparişleri Shopify'dan çek → panelde gözden geçir/düzelt → **UBL-TR XML
üret** → Hepsiburada e-Faturam portalına toplu yükle → onayla → Shopify'da
`faturalandi` etiketle.

**GİB e-Arşiv Portal artık kullanılmıyor.** Kullanıcı zaten Hepsiburada
satıcısı ve e-Faturam portalını kullanıyor; oraya XML yüklemek GİB'de SMS
imzalamaktan basit. `gib.py` ve `payload.py` duruyor ama panele bağlı değil —
GİB'e dönülürse diye saklanıyor, oradaki protokol bilgisi zor kazanıldı.

## Mimari

```
masaustu.py            uygulama giriş noktası: pencere + gömülü sunucu
derle.py               PyInstaller ile tek dosyalık .exe üretir
yayinla.py             .exe'yi GitHub Releases'e yükler
fatura/config.py       ayarlar (ayarlar.json; yoksa .env'den devralır)
fatura/shopify_api.py  Admin GraphQL: sipariş çekme, tekil arama, etiketleme
fatura/donustur.py     sipariş -> Fatura (KDV ayrıştırma, kargo dağıtımı, uyarılar)
fatura/ubl.py          Fatura -> UBL-TR 1.2 e-arşiv XML'i  ← ASIL ÇIKTI
fatura/depo.py         SQLite: durum, belge geçmişi, fatura numarası sayacı
fatura/gunluk.py       uygulama.log: beklenmeyen hatalar ve yapılan işlemler
fatura/tek_ornek.py    aynı anda tek kopya çalışsın (Windows kilidi)
fatura/guncelleme.py   GitHub Releases: sürüm kontrolü, indirme, kendini değiştirme
fatura/eposta.py       müşteriye fatura maili (PDF + SMTP)
fatura/web.py          FastAPI panel sunucusu
static/index.html      arayüzün iskeleti
static/uygulama.css    görünüm (açık/koyu tema, yazdırma)
static/uygulama.js     arayüzün tamamı (vanilla JS)
test_hesap.py          para hesabı, XML notları, sayaç (unittest, ağsız)
fatura/gib.py          KULLANILMIYOR — eski GİB e-Arşiv Portal istemcisi
fatura/payload.py      KULLANILMIYOR — eski GİB payload üreticisi
```

Katmanlar bilinçli olarak ayrık: entegratöre geçilecek olursa yalnızca
`gib.py` değişir, hesap mantığı aynen kalır.

## Hepsiburada e-Faturam — UBL-TR XML (26.08.2026)

Biçim, kullanıcının kendi hesabından indirdiği gerçek bir faturadan
(`INT2026000000361`) çıkarıldı ve **canlı yükleme ile doğrulandı**.

- `ProfileID = EARSIVFATURA`, `CustomizationID = TR1.2`, `UBLVersionID = 2.1`
- Miktar birimi **NIU** (GİB portalındaki `C62` değil)
- Tutar yazıyla: `Yalnız #Üç Yüz Yetmiş Dokuz Türk Lirası Doksan Dokuz Kuruş#`
  — `#` sınırlayıcılar ve boşluklu kelimeler şart, örnekle birebir eşleşiyor
- `CityName` = il, `CitySubdivisionName` = ilçe
- Nihai tüketici alıcı TCKN'si `11111111111`
- **Eleman sırası UBL şemasında bağlayıcı** — `ubl.py`'deki sıra örnekten
  birebir alındı, oynatma
- **İmzasız gönderiyoruz.** İmzayı portalın entegratörü (Uyumsoft) atıyor;
  `UBLExtensions`, `cac:Signature` ve XSLT eki üretilmiyor, portal kabul etti
- Yüklenen fatura portala **Taslak** olarak düşüyor; kullanıcı orada gözden
  geçirip "Gönder" diyor
- **Her ETTN bir kez kabul ediliyor.** Taslak portaldan silinse bile aynı
  UUID tekrar yüklenemez ("aynı UUID'ye sahip ve taslak durumunda olmayan bir
  fatura zaten sistemde mevcut"). Yeniden denemek gerekirse yeni UUID üret.
- Fatura numarası bizde: `SERI + YIL + 9 hane` (`MGL2026000000001`).
  Hepsiburada'nın kendi `INT` serisiyle çakışmasın diye ayrı seri.
  Sayaç veritabanında — bkz. "Fatura numarası sayacı".
- Üretim anında `depo.belge_uret()` çağrılıyor: yükleme başarılı olup
  etiketleme unutulursa iz kalmazsa aynı siparişe ikinci fatura üretilir.

## Fatura numarası sayacı (12.10.2026, 1.5.0)

Sayaç artık `ayarlar.json`'da değil veritabanında: `sayac` tablosu, anahtar
`SERI+YIL` (`MGL2026 -> 182`). **Yıl değişince yeni anahtar açılır, sıra
1'den başlar**; numaradaki yıl fatura tarihinin yılıdır (bugünün değil).

`depo.belge_uret()` numarayı alır, XML'i yazdırır ve kaydı düşer — **tek
SQLite işleminde** (`BEGIN IMMEDIATE`). Hata olursa geri sarılır: numara
harcanmaz, yarım kayıt kalmaz. Parti ortasında hata çıkarsa o ana kadar
üretilenler geçerlidir, yanıtın `hata` alanı kalanları bildirir.

Eskiden üç ayrı yoldan aynı numara iki kez verilebiliyordu; hepsi kapandı:

- **Ayarlar formu sırayı her kayıtta gönderiyordu.** Form açılıştaki değeri
  tuttuğu için, fatura ürettikten sonra Kaydet ya da "Bağlantıyı Sına"
  sayacı geri sarıyordu. Artık sıra yalnızca elle değiştirilince gider
  (`yuklenenSira` karşılaştırması) ve form her açılışta tazelenir.
- **Sıra parti sonunda kaydediliyordu.** Ortada hata olursa dosyalar yazılmış
  ama sıra ilerlememiş oluyordu.
- **Sıra bellekten okunuyordu.** İki kopya açıkken ikisi de aynı numaradan
  devam ediyordu.

Ek güvenceler: `belgeler.belge_no` birincil anahtar (aynı numara iki kez
yazılamaz) ve sayaç ne derse desin **verilmiş en büyük numaranın altından
devam edilmez** (`_son_sira`). Ayarlardan sırayı düşürmek bu yüzden
reddedilir; yükseltmek serbesttir.

`ayarlar.json > fatura_sira` yalnızca **yedek**: her partiden sonra
güncellenir, `sayac` tablosu boşsa (ilk geçiş ya da silinmiş veritabanı)
sayaç oradan devralınır.

**Numaralar eskiden yeniye verilir.** Liste yeniden eskiye sıralı olduğu
için eskiden belge numarası büyürken fatura tarihi geriye gidiyordu;
`xml_uret` artık partiyi sipariş zamanına göre sıralıyor.

### Belge geçmişi

`belgeler` tablosu üretilen her XML'in kalıcı izidir (`uretildi` |
`yuklendi` | `iptal`). Yeniden üretme ve geri alma satır silmez, `iptal`
yapar. `faturalar` tablosu ise siparişin şu anki durumudur (sipariş başına
tek satır).

Bu olmadan önce yeniden üretim eski numarayı iz bırakmadan eziyordu:
gerçek veritabanında `MGL2026000000165–173` böyle kayboldu.

## GİB protokolü — zor kazanılmış bilgiler (ARTIK KULLANILMIYOR)

Bunlar GİB test ortamında **canlı denenerek** bulundu. Dokümante değil.

1. **`faturaUuid` BOŞ gönderilmeli.** ETTN'i portal kendisi atar. Kendi UUID'ini
   koyarsan `"Ettn ya eksik ya boş ya da 36 uzunluk sınırına uymuyor"` hatası
   gelir — mesaj yanıltıcıdır, UUID geçerli olsa bile reddedilir.
2. **Yanıtta ETTN dönmez.** Hangi taslağın hangi siparişe ait olduğu, oluşturma
   öncesi/sonrası taslak kümesi farkından ve `belgeNumarasi` sırasından
   eşleştirilir (`web.py > taslak_olustur`). Taslak kaydında `siparisNumarasi`
   alanı **yoktur**; sadece şu 7 alan döner:
   `belgeNumarasi, aliciVknTckn, aliciUnvanAdSoyad, belgeTarihi, belgeTuru, onayDurumu, ettn`
3. **`json.dumps(jp)` — `ensure_ascii=True` bırak.** Değiştirme.
4. **Taslak oluşturmak SMS istemez; sadece imzalamak ister.** `SMSSIFRE_DOGRULA`
   komutu `DATA` olarak bir taslak **listesi** alır → tek kodla toplu imza.
   Toplu kesim tamamen buna dayanıyor.
5. **Legacy TLS gerekli.** `ssl` bağlamında `OP_LEGACY_SERVER_CONNECT` (0x4)
   açılmazsa bağlantı kurulmaz. Bkz. `gib._ssl_baglami()`.
6. Uçlar: `POST /earsiv-services/assos-login` (token), `POST /earsiv-services/dispatch`
   (`cmd` + `callid` + `pageName` + `token` + `jp`). Üretimde `assoscmd=anologin`,
   testte `login`.

## Shopify kimlik doğrulaması — değişti (21.08.2026)

Shopify **artık Admin içinden `shpat_...` veren "admin-created custom app"
açtırmıyor** (doküman: *"You can no longer create new admin-created custom
apps"*). Mevcut olanlar çalışmaya devam ediyor.

Bu proje için doğru yol **client credentials grant**: uygulama Dev
Dashboard'da açılır, `POST https://{magaza}/admin/oauth/access_token` ucuna
`client_id` + `client_secret` + `grant_type=client_credentials` gönderilir,
karşılığında **24 saatlik** bir erişim tokeni alınır. Token yine
`X-Shopify-Access-Token` başlığıyla kullanılır, GraphQL tarafı aynı.

- İstemci kimliği/gizli anahtarı **doğrudan GraphQL'e gönderme** — "Invalid
  API key or access token" alırsın. Önce takas et.
- Token `shopify_api._token_deposu` içinde modül düzeyinde saklanıyor. Panel
  her istekte yeni `Shopify()` kurduğu için önbellek nesnede değil modülde
  olmak zorunda.
- Süre dolmadan 5 dk önce yenileniyor; ayrıca 401 gelirse önbellek atılıp
  bir kez yeniden deneniyor (panel gece boyu açık kalabilir).
- **Uygulama ile mağaza aynı organizasyonda olmalı**, yoksa
  `shop_not_permitted`. Mağazanın Dev Dashboard > Dev stores altında
  görünmesi gerekiyor; Admin'den açılmış mağazalar organizasyona dahil
  olmayabiliyor.
- `SHOPIFY_TOKEN` dolu ise takas atlanır — eski tokenler için geri uyumluluk.

### API sürümü ve sorgu (12.10.2026, 1.6.0)

- **`SHOPIFY_API_SURUMU` güncel tutulmalı.** Shopify emekli sürüme gelen
  isteği hata vermeden en eski desteklenen sürümle yanıtlıyor: `2025-07`
  istenirken `2025-10` dönüyordu. Gerçekte hangi sürümün yanıtladığı
  `x-shopify-api-version` başlığında. Şu an `2026-10`.
- Kullanımdan kalkan alanlar `x-shopify-api-deprecated-reason` başlığında
  listeleniyor. `Customer.email` / `Customer.phone` yerine
  `defaultEmailAddress { emailAddress }` / `defaultPhoneNumber
  { phoneNumber }` kullanılıyor; `MailingAddress.countryCode` sorgudan
  çıkarıldı (kullanılmıyordu). Kaldırılan bir alan sorgunun tamamını
  düşürür, o yüzden başlık boş kalmalı.
- Liste sorgusu `(financial_status:paid OR financial_status:partially_refunded)`
  arıyor. Yalnızca `paid` arandığında kısmi iadeli siparişler hiç
  listelenmiyor, faturasız kalıyordu.
- Kalem adı `lineItems.name`'den geliyor (ürün + varyant: "Xbox Kol Standı
  - Mavi"); `title` yalnızca ürün adı, renk/boy faturada görünmüyordu.
- Sorgu maliyeti düşük: 50 siparişlik liste ~220, `nodes(ids:)` ~30 puan
  (tek sorgu sınırı 1000).

## Para hesabı — bozma

Shopify fiyatları KDV **dahil** tutar, fatura KDV hariç matrah ister. Her şey
`Decimal`; float kullanılmıyor. Korunması gereken üç kural:

```
birimFiyat x miktar = malHizmetTutari
malHizmetTutari x kdvOrani = kdvTutari
toplam matrah + toplam KDV = odenecekTutar
```

Kargo 1.9.0'dan beri kullanıcının kararıyla **ayrı satır** ("Kargo Bedeli",
ürünlerle aynı KDV oranı; `KARGO_AYRI`). Önceki bütün faturalarda ürün
satırlarına tutar oranında dağıtılmıştı; `/api/gecmis/tamamla` bu yüzden eski
yöntemi kullanır.
Fatura toplamı ile tahsilat arasındaki kuruş farkı gizlenmez, `Fatura.sapma`
olarak panele "sapma" rozetiyle taşınır.

Ürünlerin tamamı bedelsizse (%100 indirim) oran kurulamaz; kargonun tamamı
son satıra yazılır. 1.6.0'dan önce bu durumda kargo **her satıra tam**
yazılıyordu (gerçek siparişlerde hiç yaşanmamış bir kenar durumu).

### İndirim tahsisleri — `discountedTotalSet` KULLANMA (21.08.2026'da bulundu)

Satır net tutarı **`originalTotalSet` eksi `discountAllocations` toplamı**
olarak hesaplanır. Sebep, canlı veriyle bulundu:

`lineItem.discountedTotalSet` yalnızca **satır bazlı** indirimi yansıtıyor
(`discountApplications.allocationMethod == "EACH"`). Sipariş geneline yayılan
indirim (`allocationMethod == "ACROSS"` — ör. "%25 kupon") o alanda **hiç
görünmüyor**; satır indirimsizmiş gibi duruyor, `totalDiscountSet` bile 0.00.
`discountAllocations` ise her iki türü de içeriyor.

Eski kod `discountedTotalSet` kullanıyordu ve **faturayı tahsilattan yüksek
kesiyordu**. 54 gerçek siparişte 9'unda sapma vardı; en büyüğü **#1060'ta
467.49 TL** (fatura 1869.97 / tahsilat 1402.48). Düzeltmeden sonra büyük sapma
sıfır: 41 sipariş tam 0.00, 13 sipariş 1–2 kuruş (birim fiyat ekseninde KDV
ayrıştırma + kargo dağıtımının kaçınılmaz yuvarlaması).

Doğrulama: `originalTotalSet − tahsisler` toplamı, siparişin
`currentSubtotalPriceSet` değerine birebir eşit çıkıyor.

Adres: Shopify'da Türkiye adresleri düzensiz (`province` genelde `null`, `city`
bazen ilçe adı). Şehir, **posta kodunun ilk iki hanesinden** (plaka kodu)
türetiliyor — "Milas / 48200" → Muğla ili + Milas ilçesi. Telefonlar 10 haneye
normalize ediliyor.

**İl adı karşılaştırmaları `donustur.duz()` ile yapılır, `casefold()` ile
değil.** Shopify bazı illeri Türkçe harfsiz gönderiyor (`Istanbul`, `Izmir`);
`casefold()` İ/ı ayrımını koruduğu için bunlar il olarak tanınmıyor, ilçe
sanılıp faturaya ilçe diye yazılıyordu (166 siparişin 25'inde).

**İlçe boş olabilir** — portal adresi yazıldığı gibi kabul ediyor (kullanıcı
teyidi, 12.10.2026). Siparişlerin %58'inde müşteri ilçeyi ayrı yazmıyor; bu
yüzden önizlemede ilçe "eksik" sayılmıyor. İlçe doğrulaması ekleme.

## Saat dilimi (12.10.2026)

Shopify `createdAt` değerini **UTC** verir. `donustur.yerel_zaman()` onu
Türkiye saatine (`config.TURKIYE`, sabit UTC+3) çevirir; fatura tarihi ve
saati buradan çıkar. Çevrilmeden kullanıldığında gece 00:00–03:00 arası
verilen siparişlerin faturası bir gün önceye düşüyordu (170 siparişin 9'u;
#1148 ay sınırını aşıp Ekim yerine Eylül'e yazılıyordu).

Tarih filtresi de aynı şekilde: `shopify_api._gun_siniri()` günün Türkiye
saatiyle başını/sonunu UTC'ye çevirip sorguya koyar.

## Test etme

GİB'in herkese açık test hesabı: kullanıcı kodu `33333301`, şifre `1`,
`GIB_TEST_MODU=true`. Test ortamında **SMS imzalama çalışmaz** (kayıtlı telefon
yok) — 1. ve 2. adım doğrulanabilir, 3. adım doğrulanamaz.

GİB döneminde test kayıtları `fatura-test.db`'ye, gerçekler `fatura.db`'ye
yazılıyordu. **Bu ayrım artık yok** — bkz. "Veritabanı dosyası".

**Test ortamı paylaşımlıdır.** Oraya gerçek müşteri adı/adresi/telefonu
gitmesin diye `payload._test_kimligi()` artık `GIB_TEST_MODU=true` iken alıcı
ad/soyad/ünvan, adres, telefon, e-posta ve TCKN alanlarını uydurma değerlerle
değiştiriyor. **Tutarlar, il/ilçe ve posta kodu aynen kalır** — hesap ve adres
türetme yine baştan sona doğrulanabilsin diye. Yani panel test modunda gerçek
siparişlerle güvenle çalıştırılabilir.

Sandbox'ın ne kadar başıboş olduğunun kanıtı: `33333301` hesabının ünvanına
başkası küfür yazmış durumda. Oraya hiçbir gerçek veri gönderme.

**GİB tek oturuma izin verir.** İkinci bir giriş denemesi şu hatayı alır:
`"Sisteme aynı anda birden fazla giriş yapamazsınız."` Bu sadece test
ortamının derdi değil — **gerçek çalıştırmada da tarayıcıda e-Arşiv Portal
açıksa panel giriş yapamaz.** Panelden önce portaldan "Güvenli Çıkış" yap.
Oturum sunucu tarafında bir süre daha açık kalabiliyor; `kapat()` çağrılsa
bile hemen serbest kalmayabilir.

`33333301` çoğu zaman başkası tarafından kullanımda oluyor. `33333302`
(şifre yine `1`, mükellef "Kaya a.ş", VKN 3333333302) alternatif olarak
çalıştı — 333333xx aralığındaki diğer kodlar da denenebilir.

**`fatura_sil` test ortamında çalışmıyor.** Payload'ın her varyantı
(`belgeTarihi` gg/aa/yyyy, `hangiTip` ekli, sadece ettn+belgeNumarasi, tekil
sözlük) `"Silinirken bir sorun oluştu."` dönüyor; taslak duruyor. Onaylanmamış
taslak olmasına rağmen. Bu yüzden test ortamında bıraktığın taslaklar
temizlenemeyebilir — mümkün olduğunca az taslak oluştur.

## Arayüz ve belge içeriği (24.12.2026, 1.7.0)

Aşağıdaki eski bölümlerde anlatılan üç adımlı panel kalktı (`/api/onizleme`,
`/api/klasoru-ac`, "Faturalananları da göster"). Şimdi iki sekme var:

- **Siparişler:** solda liste, sağda seçili siparişin faturası. Açılışta
  kendiliğinden gelir. Gruplar: "Önce bir bak" (eksik bilgi, tutmayan tutar),
  "Kesilmeye hazır" (kargolanmış; yalnızca bunlar kendiliğinden seçilir),
  "Henüz kargolanmadı". Hazırlanınca sağda üç adımlı yükleme kâğıdı açılır.
- **Kesilenler:** `belgeler` tablosu; ay toplamları, arama, resmî faturayı
  tarayıcıda açma, yazdırma, geri alma.

`belgeler.icerik` faturanın tamamını (JSON), `belgeler.xml` yüklenen dosyayı
saklar. 1.7.0 öncesi belgelerin içeriği ilk açılışta siparişten tamamlanır
(`/api/gecmis/tamamla`); toplamı kesilen tutarla tutmayan tamamlanmaz.
`/api/dosyalari-ac` dosyaları veritabanından yeniden yazar, üretim klasörünün
silinmiş olması sorun değil.

**Eksik bilgiyle fatura üretilmez** (`Fatura.eksikler`); şirkete vergi
numarasız kesim de buna dahil. Aynı kural `uygulama.js > eksikler()` içinde
de var, birini değiştirirsen ötekini de değiştir.

**Günlük yedek:** `depo.yedekle()` açılışta `yedek/gunluk/` altına kopya alır,
son 14 gün tutulur.

## İnternet satışı bilgileri (1.7.0)

509 sayılı tebliğ (IV.2.4.5) internet satışında site adresi, ödeme şekli ve
tarihi, taşıyanın ünvanı ve VKN'si, gönderim tarihi, iade bölümü ve "Bu satış
internet üzerinden yapılmıştır." ibaresini zorunlu tutuyor. Hepsiburada kendi
faturalarında bunları tek bir `cbc:Note` içinde yazıyor (INT2026000000644);
`ubl.internet_notlari()` aynı biçimi üretiyor.

- Kargo firması takip bağlantısından tanınır (`donustur.KARGO_FIRMALARI`);
  Shopify'da firma adı "Other" geliyor. Gönderilerin neredeyse hepsi hepsiJET.
- **İade bölümü** resmî faturada görünüm şablonundan gelir; bizim
  yüklediğimiz faturalarda çıkıp çıkmadığı doğrulanmadı, ilk 1.7.0+ taslağında
  bak. Müşteriye giden PDF'te her durumda var (`IADE_BOLUMU`).

## İptal ve iade (1.9.0)

`/api/iadeler`: `faturalandi` etiketli olup sonradan iptal ya da iade edilen
siparişler; Siparişler ekranının başında kutu olarak çıkar, iki yol gösterir:

- **Ürün hiç gitmediyse** fatura portalda iptal edilir, sonra uygulamada geri
  alınır. Süreyi kaynaklar 7 ya da 8 gün diyor; kesin konuşma.
- **Ürün geri geldiyse** fatura iptal edilmez. Müşterinin doldurup imzaladığı
  iade bölümü gider pusulası yerine geçer (509, IV.2.4.5). `iade_durumu`
  siparişin o anki halini saklar; yeni bir iade olursa yeniden uyarır.

## Müşteriye fatura maili

Uygulama gönderir (`fatura/eposta.py`, 1.8.0): info@magicland3d.com,
Hostinger SMTP, 465/SSL. Şifreyi kullanıcı Ayarlar'dan girer, arayüze geri
gönderilmez. e-Faturam'ın kendi mail ayarı kapalı kalmalı, yoksa müşteriye iki
mail gider.

- **Müşteriye "sen" denir, "siz" denmez** (marka dili): mail, PDF'teki iade
  bölümü ve müşterinin gördüğü her yazı.
- Konu ve metin Ayarlar'dan değişir (`eposta_konu`, `eposta_metin`; `{ad}`,
  `{siparis}`). Önizleme (`/api/mail-onizleme`) ile gönderim aynı
  `eposta.fatura_icerigi()`'ni kullanır; ekranda görülen neyse o gider. Logo
  mailin içinde gömülü (`static/mail_logo.png`).
- "Kesildi İşaretle"den sonra kutusu işaretliyse otomatik, Kesilenler'den tek
  tek. `belgeler.mail_zamani` doluysa yalnızca kullanıcı isterse yinelenir.
  Yalnızca `yuklendi` durumundaki belge gönderilir.
- **Ek, uygulamanın kendi PDF'idir.** Resmî PDF otomatik alınamıyor: herkese
  açık fatura sayfası reCAPTCHA istiyor. Maile resmî faturanın bağlantısı da
  yazılır.
- PDF'i Edge üretir (`--headless --print-to-pdf`), `/?belge=NO` sayfasından.
  Sayfa çizim bitince başlığını belge numarası yapar; numara PDF'te yoksa mail
  gönderilmez.

## Bilinen eksikler / muhtemel sıradaki işler

- **KDV oranı ürün bazında değil.** Hepsiburada anahtarlık askılarını %10 ile
  kesiyor, uygulama her şeyi %20. Doğrusu mali müşavire sorulacak.

- **Geçmiş siparişler — çift fatura riski YOK (21.08.2026 teyidi).** Kullanıcı
  Shopify siparişleri için bugüne kadar *hiç* fatura kesmedi; faturalamaya
  doğrudan bu araçla başlıyor. Elle faturalanmış sipariş olmadığı için toplu
  `faturalandi` etiketleme betiğine gerek kalmadı — bu madde kapandı.
  Yerine geçen asıl soru **birikmiş sipariş yığını**: ilk çalıştırmada
  mağazanın o güne kadarki bütün ödenmiş siparişleri listeye düşecek.
  Bunların geçmiş tarihli faturalanıp faturalanamayacağı bir **mevzuat
  sorusudur** (e-Arşiv faturasının düzenlenmesi için bir süre sınırı var);
  kesin konuşma, mali müşavire sordur. `donustur.py` faturaTarihi'ni
  siparişin `createdAt` alanından alır, yani yığın faturalanırsa faturalar
  geçmiş tarihli düzenlenir — kullanıcı bunu bilerek karar vermeli.
  Tarih filtresi bu yüzden eklendi (21.08.2026) — amacı çift faturayı
  önlemek değil, birikmiş yığını küçük partilere bölmek.
- **Shopify 60 gün penceresi:** uygulamalar varsayılan olarak yalnızca son
  60 günün siparişlerini okur. Daha eskisi gerekiyorsa `read_all_orders`
  izni eklenmeli. (12.10.2026'da 5 ay önceki siparişler okunabiliyordu;
  izin verilmiş görünüyor.)
- (GİB akışı) ETTN eşleştirmesi aynı anda başka bir oturumdan fatura
  kesilirse kayabilir; isim bazlı doğrulama eklenebilir.
- (GİB akışı) İmzalanmış faturaların PDF'ini indirme yok
  (`gib.indirme_linki` hazır).
- **Numara farkı (karar: dokunulmayacak):** Eylül 2026'da kesilen 89 faturanın
  portaldaki numarası 1–80 ve 165–173, uygulamadaki kaydı 81–160 ve 174–182
  (yeniden üretim eski kaydı ezmişti). Tutarlar birebir. Bu faturaların resmî
  bağlantısı uygulamadan açılmaz, mail atılmamalı.
- İl bilinmiyorsa (posta kodu yok, il yazılmamış, şehir alanına ilçe
  yazılmış) faturada il de ilçe de aynı çıkıyor (ör. Kadıköy / Kadıköy).
  Çözmek için ilçe→il listesi gerekir; kullanıcı gözden geçirme ekranında
  elle düzeltebiliyor.

## Veritabanı dosyası (12.10.2026, 1.6.0)

Kayıtlar `fatura.db`'de. 1.5.0'a kadar dosya adı `gib_test_modu`'na
bağlıydı; o ayarın varsayılanı True ve arayüzde düğmesi kalmadığı için
**gerçek kayıtlar `fatura-test.db` adlı dosyada birikti** (93 fatura, belge
geçmişi, sayaç). "Test dosyası" diye silinseydi hepsi giderdi.

`depo.eski_veritabanini_tasi()` açılışta bir kez çalışır:

1. `fatura-test.db`'nin kopyasını `yedek/` klasörüne alır.
2. Varsa eski `fatura.db`'yi de `yedek/`'e taşır (içindekiler yeni dosyaya
   karışmaz; kurulu kopyada 2 eski deneme kaydı vardı).
3. `fatura-test.db`'yi `fatura.db` adına taşır.

Bir adım başarısız olursa (dosya kilitli vb.) eski dosya yerinde kalır,
`config.VERITABANI` onu göstermeye devam eder ve sonraki açılışta yeniden
denenir. Yarım kalmış işlem günlüğü (`-journal`/`-wal`) varsa taşıma o
açılışta atlanır.

## Hata günlüğü (1.6.0)

`uygulama.log` (veri klasöründe, 1 MB × 3 dosya). Uygulama penceresiz
çalıştığı için beklenmeyen hatalar eskiden hiçbir yere düşmüyordu.

- `web._beklenmeyen_hata`: yakalanmamış her istisna traceback'iyle günlüğe
  yazılır, panele `{"detail": "Beklenmeyen bir sorun oluştu…"}` döner
  (eskiden yalnızca "HTTP 500" görünüyordu).
- Shopify hataları ayrıntısıyla günlüğe, kısa ve okunur haliyle panele
  gider. Ağ hataları `Shopify._cagir` içinde `ShopifyHatasi`'na çevrilir;
  çevrilmediğinde internet kesintisi de "HTTP 500" oluyordu.
- Üretim, işaretleme ve geri alma birer satırla kaydedilir.
- **Günlüğe müşteri adı/adresi/e-postası yazma**; sipariş ve belge numarası
  yeter.

"Bazen bir şey oldu" denirse önce buraya bak.

## Sunucu sipariş verisini bellekte tutmaz (1.6.0)

Eskiden `/api/siparisler` hesapladığı faturaları bellekte saklıyor,
önizleme ve üretim oradan okuyordu. İki sorunu vardı: ayar kaydetmek belleği
silince "Sipariş bellekte yok" hatası çıkıyordu, ve sabah çekilen listeyle
öğleden sonra üretim yapılınca arada iptal/iade olan sipariş eski haliyle
faturalanabiliyordu.

Şimdi `web._taze_faturalar()` hem önizlemede hem üretimde seçili siparişleri
kimlikleriyle yeniden çeker (`Shopify.siparisleri_getir`, `nodes(ids:)`,
50'lik parçalar). İptal edilmiş, iade edilmiş, başka yerde faturalanmış ya da
bulunamayan sipariş varsa **hiçbiri işlenmez**, hangileri olduğu söylenir.
Panel ayrıca kullanıcının gördüğü toplamları gönderir
(`beklenen_toplamlar`); üretim anındaki toplam tutmuyorsa üretim durur.

Bellekte yalnızca `_numaralar` (id → "#1105") kalır, o da mesajlarda
okunaklı ad göstermek için.

## Masaüstü uygulaması (21.08.2026'da eklendi)

**Uygulamayı yalnızca Berke kullanıyor** (12.10.2026; başta Simay için
tasarlanmıştı). Yine de `.bat` yok, konsol yok, dosya düzenlemek yok;
arayüz metinleri kısa ve sade kalır.

Kurulu kopya `%LOCALAPPDATA%\Programs\Magicland Fatura\` altında; veritabanı,
ayarlar, `faturalar/` ve günlükler de orada (.exe'nin yanı).

**Tek kopya çalışır** (`tek_ornek.kilidi_al()`): açılış birkaç saniye
sürdüğü için simgeye ikinci tıklama ikinci bir uygulama açıyordu. İkinci
kopya artık açık pencereyi öne getirip çıkar. Kilit duruyor ama 15 sn
içinde pencere çıkmıyorsa önceki kopya takılmış sayılır ve açılış devam
eder — güncelleme sonrası "kapat-aç" sırasında kullanıcı uygulamasız
kalmasın diye.

- **Kabuk:** `masaustu.py` — uvicorn'u arka planda **boş bir portta** açar
  (8787 sabit değil; dolu olabilir), pywebview penceresinde gösterir.
  Sunucu hazır olana kadar animasyonlu açılış ekranı gösteriliyor.
- **Paketleme:** `derle.py` → PyInstaller `--onefile --windowed`. Tek dosya
  şart: güncelleme mekanizması çalışan .exe'nin adını değiştirip yerine
  yenisini koyuyor, çok dosyalı dizinde bu işe yaramaz.
- **static/ yolu:** paketliyken `sys._MEIPASS` altına açılıyor;
  `config.kaynak_klasoru()` bunu çözüyor. `__file__` güvenilir değil.
- **Veri yeri:** paketliyken `%APPDATA%\Magicland Fatura` (ayarlar.json +
  .db). Kaynaktan çalışırken proje klasörü — geliştirme akışı bozulmasın.
  onefile geçici klasörü her kapanışta silindiği için oraya yazılamaz.

### Ayarlar artık .env değil

`ayarlar.json` asıl kaynak. `ayarlar.json` yoksa bir kereliğine `.env`'den
devralınıyor (mevcut kurulumlar bozulmasın). `config` modülündeki BÜYÜK_HARF
adlar duruyor; `_globalleri_tazele()` onları yerinde güncelliyor, bu yüzden
ayar kaydetmek **yeniden başlatma gerektirmiyor**.

- Gizli alanlar (`GIZLI_ALANLAR`) arayüze **hiç gönderilmiyor**; yalnızca
  "dolu mu" bilgisi gidiyor. Kullanıcı alanı boş bırakırsa eski değer korunur.
- `POST /api/ayarlar` kaydettikten sonra Shopify token önbelleğini bırakıyor
  ve `depo.hazirla()`'yı yeniden çağırıyor.
- Fatura serisi kaydedilirken doğrulanır: tam 3 karakter, yalnızca A-Z ve
  rakam (belge numarası 16 hane olmak zorunda).

### Güncelleme

Public depo `Icepun/shopify-earsiv-fatura`, GitHub Releases API. Yeni sürüm
için: `config.SURUM`'u yükselt → `derle.py` → `vX.Y.Z` etiketiyle release,
.exe'yi ekle.

Windows çalışan .exe'nin **üzerine yazdırmaz** ama **adını değiştirtir**:
`Uygulama.exe -> Uygulama.eski.exe`, `Uygulama.yeni.exe -> Uygulama.exe`.
Artık dosya sonraki açılışta `eski_surumu_temizle()` ile siliniyor.

İndirme arka planda; ilerleme `/api/guncelleme/durum` ile yüzde olarak
okunuyor (belirli ilerleme çubuğu). `httpx.stream`'e **timeout=None verme** —
ağ takılınca indirme %0'da sonsuza kadar asılı kalıyor ve kullanıcı hiçbir
şey görmüyordu; şimdi connect/read sınırı + 3 deneme var.

### Uygulama kendini yeniden başlatmıyor — bilerek

Dosya değiştirildikten sonra kullanıcıya "kapatıp yeniden açın" deniyor.
Otomatik yeniden başlatmanın **dört yolu denendi, dördü de tutmadı**
(Windows 11, PyInstaller onefile, penceresiz):

| Yöntem | Sonuç |
|---|---|
| `os.startfile(exe)` | Yeni örnek açılıyor ama PyInstaller "Error" kutusuyla ölüyor — eski sürüm hâlâ ayakta |
| `subprocess.Popen(..., DETACHED_PROCESS)` | Yardımcı süreç biz kapanınca birlikte ölüyor |
| `cmd /c start "" exe` | Aynı şekilde ölüyor |
| Bekleyip açan `.cmd` + `os.startfile(show_cmd=0)` | `.cmd` sonuna kadar çalışıyor (kendini siliyor) ama başlattığı uygulama ayağa kalkmıyor |

İzole testte `os.startfile` ile açılan çocuk süreç ebeveyn `os._exit(0)`
yaptıktan sonra **yaşıyor** — yani mekanizma değil, uygulamanın kendi
başlangıcı takılıyor. Tekrar denemeye kalkarsan `guncelleme.log`'a bak,
körlemesine uğraşma.

Tek çift tıklamaya değmez; kullanıcıya söylemek sıfır riskli ve her seferinde
çalışıyor (1.0.14 -> 1.0.15 ile uçtan uca doğrulandı).

### `private_mode` kapatma

`webview.start()` çağrısında `private_mode=False` **verme**. Kapalıyken
WebView2 sabit bir profil klasörü kullanıyor ve aynı anda iki örnek
açılamıyor. Varsayılan (True) her örneğe kendi geçici klasörünü veriyor.
Kalıcı veri zaten sunucu tarafında.

.exe **imzalı değil** — Windows SmartScreen ilk açılışta "bilinmeyen
yayımcı" diyecek. Kod imzalama sertifikası alınmadıkça bu sürecek.

## Fatura tarihi — parti bazında seçiliyor

Mali müşavir, **birikmiş geçmiş siparişlerin bugünün tarihiyle** kesilmesini
istedi; bundan sonrakiler siparişin kendi tarihiyle gidiyor. Bu yüzden
önizleme ekranında "Fatura tarihi: Siparişin kendi tarihi / Bugün" seçimi var
(`TaslakIstegi.bugun_tarihli`, `ubl_fatura(belge_tarihi=..., belge_saati=...)`).

**Faturadaki iki tarih daima aynı olur** — `IssueDate` ve
`OrderReference/IssueDate`. Kullanıcının portalda kestiği mevcut faturalarda
da öyle. Siparişin gerçek tarihini faturaya ayrıca yazmıyoruz; hangi siparişe
ait olduğu `OrderReference/ID`'deki sipariş numarasından belli.

## Yanlış kesilen faturayı geri alma

`/api/faturayi-geri-al`: Shopify'daki `faturalandi` etiketini kaldırır
(`tagsRemove`) ve belgeyi geçmişte `iptal` yapar (`depo.geri_al`). Sipariş
yeniden "bekliyor" olur ve **yeni belge numarası + yeni ETTN** ile tekrar
üretilir — portal aynı UUID'yi ikinci kez kabul etmiyor; eski numara da bir
daha verilmez.

Panelde faturalanmış satırlar seçilebilir ama "Gözden Geçir" onlar için
kapalı; yalnızca "Faturayı Geri Al" çalışır.

**Portaldaki taslağı silmek kullanıcının işi** — bu uç yalnızca bizim tarafı
temizler. Taslak değil de gönderilmiş bir fatura söz konusuysa yeniden kesmek
çift fatura demektir; o bir mevzuat sorusudur, mali müşavire sorulmalı.

## Sipariş gizleme

Deneme siparişleri listeyi kirletmesin diye kalıcı gizleme var:
`depo.gizlenenler` tablosu, `/api/gizle` ve `/api/gizlemeyi-kaldir`.
Gizlenenler listeye hiç düşmez; "Gizlenenleri göster" işaretlenince
`gizli` rozetiyle görünür ve tek tıkla geri alınır.

Fatura durumundan ayrı tutuluyor — gizlemek fatura kesmek değil, ve
yanlışlıkla gizlenen bir siparişin kurtarılabilmesi gerekiyor.

## Ayarların saklanması — iki konum

Kullanıcının makinesinde `%APPDATA%\Magicland Fatura` içindeki ayar
dosyaları **zaman zaman görünmez oldu**: uygulamanın açılış günlüğü
`dosya_var=False` derken aynı dosya diskte duruyordu. Defender tehdit kaydı
yok, kontrollü klasör erişimi kapalı, OneDrive çalışmıyor — sebep
bulunamadı, bu makineye özgü bir şey.

**Büyük olasılıkla açıklaması (12.10.2026):** Claude masaüstü uygulaması
MSIX paketi; Claude oturumundan başlatılan her süreç `%APPDATA%` altını kendi
özel kopyasına yönlendirilmiş görüyor
(`%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming\Magicland Fatura`).
Oturumdan yazılan ayar dosyasını Gezgin'den açılan uygulama görmez, tersi de
geçerli: aynı yolda oturum `sira=80`, gerçek uygulama `sira=182` görüyordu.
Yani dosya "kaybolmuyordu"; iki süreç farklı dosyaya bakıyordu. **Claude
oturumundan `%APPDATA%`'ya ya da kurulum klasörüne yazarak test etme** —
gerçek uygulama onu görmez. Kurulum klasörünü salt-okunur oku, denemeleri
yalıtılmış bir klasörde yap (`config.ayar_konumlari`'nı geçici olarak
değiştirerek).

`config.ayar_konumlari()` iki yer döner: **.exe'nin yanı**
(birincil, veritabanı da orada) ve **APPDATA** (ikincil). `kaydet()` her
ikisine de yazar, `yeniden_yukle()` dördüne birden bakar
(ayarlar + yedek × 2 konum) ve dolu olan ilkini alır.

Ek korumalar:
- `KORUNAN_ALANLAR`: kimlik alanları boş gelirse **eski değer korunur**.
  Boş bir formu kaydetmek eskiden her şeyi siliyordu.
- `ayarlar.yedek.json`: dolu her kayıtta yazılır.
- Yazma atomik: geçici dosya + `os.replace`.
- `baslangic.log`: her açılışta hangi konumda ne bulunduğu yazılır.
  Yine olursa **önce buraya bak**.

## Panel akışı — üretilip işaretlenmemiş faturalar (12.10.2026)

XML'i üretilmiş ama "faturalandı" diye işaretlenmemiş sipariş yerelde
`faturalar.durum='taslak'`, listede **"XML üretildi"** rozetiyle görünür.
Shopify'da henüz etiketi olmadığı için sipariş sorgusundan dönmeye devam
eder.

Eskiden bu satırlar da kendiliğinden seçiliyordu ve listeden "işaretle"
demenin yolu yoktu: 3. adımı işaretlemeden kapatan kullanıcının tek çıkışı
aynı siparişi yeni numarayla yeniden üretmekti (165–173 böyle yandı).
GİB dönemindeki "Bekleyen taslaklar" kutusu Hepsiburada geçişinde
arayüzden düşmüş, yalnız `/api/bekleyenler` ucu kalmıştı.

Şimdi:

- Liste ekranının başında **"N fatura işaretlenmeyi bekliyor"** kutusu var
  (`bekleyenleriYukle()`): açılışta, her "Siparişleri Getir"de ve her
  işaretleme/vazgeçmeden sonra tazelenir. İki eylem: "Portala Yükledim,
  İşaretle" ve "Vazgeç" (belge `iptal`, sipariş yeniden faturalanabilir).
- **Kendiliğinden yalnızca "faturalanmadı" satırları seçilir**
  (`kendiligindenSecilir`). "Faturalananları da göster" açıkken hepsinin
  seçili gelmesi "N Faturayı Geri Al" düğmesini hepsi için hazır tutuyordu.
- "XML üretildi" satırı elle seçilip gözden geçirilirse **onay sorulur**;
  devam edilirse eski belge `iptal` olur, yeni numara verilir.
- İşaretleme ve vazgeçme 5'erli parçalar halinde gönderilir
  (`parcaliGonder`), ilerleme çubuğu "12 / 80" diye gerçek ilerlemeyi
  gösterir.
- Fatura tutarı tahsilattan 5 kuruştan fazla sapan sipariş de
  kendiliğinden seçilmez ("tutar tutmuyor" rozeti; `tutarTutmuyor`).
  Kuruşluk yuvarlama farkları bu sınırın altında kalır.

Mesaj kutuları (1.6.0): hata ve uyarılar × ile kapatılır ve kullanıcı yeni
bir işlem başlattığında temizlenir (`mesajlariTemizle`). Bir işlemin sonunda
liste kendiliğinden yenileniyorsa o işlemin mesajları silinmez
(`olay.isTrusted` ayrımı). Önizleme kartı `fatura.uyarilar`'ı da gösterir —
eskiden hesaplanıyor ama hiç gösterilmiyordu.

## Windows notları

**Windows'ta çalıştırıldı ve doğrulandı** (21.08.2026, Windows 11 + Python
3.13.4): venv kurulumu, paketler, panel sunucusu, para hesabı ve GİB legacy
TLS bağlantısı — hepsi çalışıyor.

- Başlatma: `baslat.bat` (çift tıkla), kontrol: `kontrol.bat`.
- venv yolu `.venv\Scripts\python.exe` — macOS'taki `.venv/bin/` değil.
- `.bat` dosyaları **ASCII + CRLF** olmalı; Türkçe karakter koyma, cmd bozuk gösterir.
- `kontrol.py` **hem stdout hem stderr'i** UTF-8'e `reconfigure` ediyor ve ANSI
  renk kullanmıyor. stderr şart: beklenmeyen bir hatada traceback'teki Türkçe
  mesaj okunamaz hale geliyordu.
- `uvicorn[standard]` içindeki `uvloop` Windows'ta otomatik atlanır, sorun değil.
- Proje yolunda boşluk var ("Magicland 3D Apps"); SQLite ve venv sorunsuz,
  ama `.bat`/kabuk çağrılarında yolu tırnak içine al.

### Windows'ta çıkıp düzeltilen sorunlar

- **`.env` kodlaması.** `baslat.bat` dosyayı Not Defteri'nde açıyor; kullanıcı
  "ANSI" (cp1254) olarak kaydederse `load_dotenv` UnicodeDecodeError ile
  patlıyor ve panel hiç açılmıyordu. `config._ortami_yukle()` artık sırayla
  `utf-8-sig` → `cp1254` → `latin-1` deniyor. BOM'lu UTF-8 de destekli.
- **Tarayıcı sunucudan önce açılıyordu.** `baslat.bat` artık `start` ile
  tarayıcıyı hemen açmıyor; arka planda 8787 portunu dinleyip (en fazla 20 sn)
  sunucu ayağa kalkınca açıyor. Kullanıcı boş "sayfaya ulaşılamıyor" görmüyor.
- **Yarım kalmış kurulum sessizce geçiliyordu.** Hem `baslat.bat` hem
  `kontrol.bat` artık `.venv` klasörüne değil `.venv\Scripts\python.exe`
  varlığına bakıyor; ayrıca `baslat.bat` paketleri import ederek sınıyor ve
  eksikse tamamlıyor (pip yarıda kesilirse eskiden ModuleNotFoundError
  traceback'i çıkıyordu).

## Çalışma tarzı

- Kod ve arayüz Türkçe; değişken/fonksiyon adları da Türkçe (mevcut üsluba uy).
- Para ile ilgili bir şeye dokunursan gerçek sipariş verisiyle test et ve
  toplamların birebir tuttuğunu göster.
- Mevzuat sorularında kesin konuşma; mali müşavire danışmasını öner.
