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
node apps/kisisel/scripts/demo.ts        # anahtarsız deneme sunucusu (simülasyon, sentetik veri)
```

E.D.A Hukuk mesleki araştırma ve taslak aracıdır; nihai hukuki tavsiye yerine geçmez.
