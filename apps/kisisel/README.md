# E.D.A Hukuk — Kişisel

Tek kişinin kendi bilgisayarında kullandığı E.D.A Hukuk. Hesap, sunucu, Docker veya veritabanı kurulumu
yoktur: uygulamayı başlatın, Anthropic API anahtarınızı girin, sorunuzu yazın veya belgenizi yükleyin.

Kurumsal sürümle aynı sohbet motorunu (`@eda/assistant`), aynı kişisel veri maskelemesini (KVKK) ve aynı
tasarım sistemini (`@eda/ui`) kullanır. Büro, üyelik, faturalama, yönetim paneli gibi kurumsal bölümler
bu sürümde yoktur.

## Neler var

- **Kaynaklı sohbet**: kararlar ve mevzuat resmî kaynaklardan canlı getirilir; yanıttaki her atıf künye
  çipiyle gösterilir ve doğrulanır. Hızlı (Claude Haiku) ve Derin (Claude Sonnet) kip.
- **Belge ve resim yükleme**: PDF, Word (.docx), metin ve fotoğraf (PNG, JPEG). Fotoğraftaki yazı
  bilgisayarınızda okunur (OCR); ekran görüntüsünü doğrudan yapıştırabilirsiniz.
- **Kişisel veri maskeleme**: ad, T.C. kimlik no, telefon gibi veriler yapay zekâya gitmeden maskelenir.
- **MCP**: Claude Desktop, Claude Code ve diğer MCP araçları E.D.A Hukuk'a bağlanabilir (aşağıda).
- **Verileriniz sizde**: sohbetler ve ayarlar tek bir SQLite dosyasında, yalnız sizin okuyabileceğiniz
  bir klasörde durur. Uygulama yalnız bu bilgisayardan (127.0.0.1) erişilebilir.

## Tek dosya ile çalıştırma (Node kurmadan)

İşletim sisteminize uygun dosyayı indirip çalıştırın; Node.js veya pnpm gerekmez. Uygulama açılınca
tarayıcıda `http://localhost:8790` açılır.

| Dosya | Sistem |
| --- | --- |
| `eda-hukuk-windows-x64.exe` | Windows 10/11 (64 bit) |
| `eda-hukuk-macos-arm64` | Apple Silicon Mac (M1 ve sonrası) |
| `eda-hukuk-linux-x64` | Linux (64 bit) |

- Her dosyanın yanında `.sha256` özeti vardır; indirdiğiniz dosyanın özetini karşılaştırın.
- Dosyalar imzasızdır. Windows "bilinmeyen yayıncı" uyarısı gösterebilir ("Ek bilgi → Yine de çalıştır").
  macOS'ta Terminal'de `chmod +x eda-hukuk-macos-arm64` ve
  `xattr -d com.apple.quarantine eda-hukuk-macos-arm64`; Linux'ta `chmod +x eda-hukuk-linux-x64`.
- İlk açılışta arayüz ve yardımcı dosyalar veri klasörünün altındaki `uygulama` klasörüne açılır
  (yaklaşık 30 MB); yeni sürüm eskisinin yerini alır.
- **UYAP (UDF) çıktısı için Python 3.14 gerekir: https://www.python.org/downloads/ (Word çıktısı için
  gerekmez).** Python kuruluysa Ayarlar'dan tek tıkla etkinleşir.
- MCP için `command` olarak indirdiğiniz dosyanın kendisi, `args` olarak `["--mcp"]` yazılır (Ayarlar
  doğru yapılandırmayı gösterir).

Paketi kendiniz üretmek için: `pnpm --filter @eda/kisisel-ui build` ardından
`pnpm --filter @eda/kisisel paketle` (çıktı `apps/kisisel/dist/`; paket hangi sistemde üretilirse orada
çalışır).

## Çalıştırma (kaynak koddan)

Gereken: Node.js 24 ve pnpm (depo kökündeki `packageManager` sürümü).

```bash
pnpm install
pnpm --filter @eda/kisisel-ui build   # arayüzü derler (apps/kisisel/ui/out)
pnpm --filter @eda/kisisel start      # http://localhost:8790 açılır
```

| Ortam değişkeni | Anlamı | Varsayılan |
| --- | --- | --- |
| `EDA_PORT` | Yerel port | `8790` |
| `EDA_DATA_DIR` | Veri klasörü | Windows `%APPDATA%\EDA Hukuk`, macOS `~/Library/Application Support/EDA Hukuk`, Linux `~/.local/share/eda-hukuk` |
| `EDA_NO_BROWSER` | `1` ise tarayıcı açılmaz | — |

Fotoğraf okuma için Türkçe dil verisi (yaklaşık 9 MB) ilk kullanımda resmî depodan indirilir ve özeti
doğrulanır; sonrasında internet gerekmez.

## MCP ile bağlanma

Uygulamada **Ayarlar → Yapay zekâ araçlarından bağlan (MCP)** bölümü, bu bilgisayara göre hazırlanmış
yapılandırmayı kopyalanabilir biçimde gösterir.

- **Claude Desktop** (`claude_desktop_config.json`): `command` olarak Node, `args` olarak
  `["<yol>/apps/kisisel/src/main.ts", "--mcp"]`.
- **Claude Code**: `claude mcp add eda-hukuk -- node <yol>/apps/kisisel/src/main.ts --mcp`
- **HTTP** (uygulama açıkken): `http://127.0.0.1:8790/mcp`, `Authorization: Bearer <anahtar>` başlığıyla.
  Anahtar ayarlarda görünür ve yenilenebilir.

Araçlar: `hukuk_sor`, `karar_ara`, `karar_getir`, `mevzuat_ara`, `madde_getir`, `kunye_dogrula`.

## Geliştirme

```bash
pnpm --filter @eda/kisisel test          # sunucu testleri
pnpm --filter @eda/kisisel-ui test       # arayüz testleri
bash apps/kisisel/scripts/smoke.sh       # gerçek süreçle duman testi (önce arayüzü derleyin)
node apps/kisisel/scripts/paket-dene.ts  # tek dosya paketin duman testi (--ocr, --udf)
node apps/kisisel/scripts/demo.ts        # anahtarsız deneme sunucusu (simülasyon, sentetik veri)
```

E.D.A Hukuk mesleki araştırma ve taslak aracıdır; nihai hukuki tavsiye yerine geçmez.
