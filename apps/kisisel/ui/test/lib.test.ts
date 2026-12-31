// Kişisel arayüzün saf işlevleri: istek gövdesi (sunucu sözleşmesine uyar), akış hatası okuma, adres
// çubuğundaki sohbet kimliği, kaynak künyesi metinleri, güvenli bağlantı, tema ve karşılama.
import { ChatTurnRequest, type SourceItem } from '@eda/contracts/stream';
import { describe, expect, it } from 'vitest';
import { conversationIdFromUrl, routeFromUrl } from '../src/features/app.tsx';
import { dateState } from '../src/features/cases/case-screen.tsx';
import {
  acceptsName,
  attachmentIdsOf,
  pastedName,
  toFilePart,
} from '../src/features/chat/attachments.ts';
import {
  buildRegenerate,
  buildTurnRequest,
  copyOptions,
  turnErrorOf,
} from '../src/features/chat/chat-screen.tsx';
import { decisionParagraphs, locateQuotes } from '../src/features/decisions/decision-reader.tsx';
import { decisionHref, precheckView } from '../src/features/document/precheck-panel.tsx';
import { locateInTexts, needleOf } from '../src/features/document/reveal.ts';
import {
  conversationSources,
  conversationStatuses,
  decisionKeyOf,
  type EdaUIMessage,
  maskedCountOf,
  quotesByRef,
  splitMessageText,
} from '../src/lib/chat-types.ts';
import { greetingFor } from '../src/lib/greeting.ts';
import {
  claudeCodeHttp,
  claudeCodeStdio,
  desktopConfig,
  shellQuote,
} from '../src/lib/mcp-config.ts';
import { parseTheme } from '../src/lib/prefs.ts';
import {
  accessDateOf,
  chipLabel,
  chipMeta,
  citationWarnings,
  istanbulToday,
  portalName,
  safeHref,
} from '../src/lib/sources.ts';

const ID = '0b9c3c2e-6c1f-4f7a-9d5e-2a1b3c4d5e6f';

const source: SourceItem = {
  ref: 'K1',
  kind: 'decision',
  sourceId: 'bedesten:1',
  shortKunye: 'Y. 3. HD 2024/1 E.',
  title: 'Yargıtay 3. HD',
  origin: 'live',
  portal: 'bedesten',
  retrievedAt: '2026-12-23',
  relevance: 'high',
};

describe('istek gövdesi', () => {
  it('yalnız son kullanıcı mesajı; sunucu şemasından geçer', () => {
    const messages: EdaUIMessage[] = [
      {
        id: ID,
        role: 'user',
        parts: [
          { type: 'text', text: 'Kira ' },
          { type: 'text', text: 'artışı' },
        ],
      },
    ];
    const body = buildTurnRequest(messages, 'edai-pro');
    expect(ChatTurnRequest.parse(body).message?.parts).toEqual([
      { type: 'text', text: 'Kira artışı' },
    ]);
    expect(body.alias).toBe('edai-pro');
    expect(() => buildTurnRequest([], 'edai-flash')).toThrow();
    expect(ChatTurnRequest.parse(buildRegenerate('edai-flash', ID)).trigger).toBe(
      'regenerate-message',
    );
  });

  it('akış hatası: sunucu zarfı okunur, değilse genel ileti', () => {
    const env = JSON.stringify({
      error: { code: 'AI_POLICY_NO_PROVIDER', message: 'Anahtar yok' },
    });
    expect(turnErrorOf(new Error(env))).toEqual({
      code: 'AI_POLICY_NO_PROVIDER',
      message: 'Anahtar yok',
    });
    expect(turnErrorOf(new Error('ağ koptu'))).toEqual({ code: null, message: 'ağ koptu' });
    expect(turnErrorOf('x').code).toBeNull();
  });

  it('adres çubuğu: yalnız geçerli UUID sohbet açar', () => {
    expect(conversationIdFromUrl(`?sohbet=${ID}`)).toBe(ID);
    expect(conversationIdFromUrl('?sohbet=../../etc')).toBeNull();
    expect(conversationIdFromUrl('')).toBeNull();
    expect(routeFromUrl(`?dilekce=${ID}`)).toEqual({ kind: 'doc', id: ID });
    expect(routeFromUrl(`?sohbet=${ID}`)).toEqual({ kind: 'chat', id: ID });
    expect(routeFromUrl(`?dilekce=x&sohbet=${ID}`)).toEqual({ kind: 'chat', id: ID });
    expect(routeFromUrl('?dilekce=../../etc')).toBeNull();
  });
});

describe('mesaj parçaları', () => {
  it('çalışma notu ile yanıt ayrılır; kaynak, durum ve maskeleme okunur', () => {
    const m = {
      id: ID,
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Önce arıyorum.' },
        { type: 'step-start' },
        { type: 'text', text: 'Yanıt [K1].' },
        { type: 'data-sources', id: 's', data: { sources: [source] } },
        {
          type: 'data-citations',
          id: 'c',
          data: {
            final: true,
            citations: [
              { citationId: ID, ref: 'K1', raw: '[K1]', status: 'verified', blocking: 'none' },
            ],
          },
        },
        {
          type: 'data-notice',
          id: 'n',
          data: { code: 'masking_applied', level: 'info', message: '', meta: { count: 2 } },
        },
      ],
    } as EdaUIMessage;
    expect(splitMessageText(m)).toEqual({ notes: ['Önce arıyorum.'], answer: 'Yanıt [K1].' });
    expect(conversationSources([m]).get('K1')?.shortKunye).toBe('Y. 3. HD 2024/1 E.');
    expect(conversationStatuses([m]).get('K1')).toEqual({ status: 'verified' });
    expect(maskedCountOf(m)).toBe(2);
  });
});

describe('künye metinleri', () => {
  it('portal, erişim tarihi ve erişilebilir ad', () => {
    expect(portalName(source)).toBe('UYAP');
    expect(portalName({ origin: 'user' })).toBe('Eklenen belge');
    expect(accessDateOf(source)).toBe('23.12.2026');
    expect(accessDateOf({ retrievedAt: '2026-12-22', fetchedAt: '2026-12-22T22:30:00Z' })).toBe(
      '23.12.2026',
    );
    expect(chipMeta(source)).toBe('UYAP, erişim 23.12.2026');
    expect(chipLabel(source, 'verified')).toBe(
      'Kaynak: Y. 3. HD 2024/1 E (UYAP, erişim 23.12.2026). Durum: Doğrulandı.',
    );
    expect(chipLabel(source, 'out_of_context', 'quote_mismatch')).toContain(
      'Alıntı kaynakta bulunamadı',
    );
  });

  it('bağlantı yalnız resmî alan adlarında ve https ile', () => {
    expect(safeHref('https://mevzuat.adalet.gov.tr/ictihat/1')).toBe(
      'https://mevzuat.adalet.gov.tr/ictihat/1',
    );
    expect(safeHref('https://normkararlarbilgibankasi.anayasa.gov.tr/x')).not.toBeNull();
    expect(safeHref('http://mevzuat.adalet.gov.tr/')).toBeNull();
    expect(safeHref('https://kotu.example/')).toBeNull();
    expect(safeHref('https://u:p@mevzuat.gov.tr/')).toBeNull();
    expect(safeHref('javascript:alert(1)')).toBeNull();
  });
});

describe('tema ve karşılama', () => {
  it('bilinmeyen tema sistem olur', () => {
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme('mor')).toBe('system');
    expect(parseTheme(null)).toBe('system');
  });

  it('günün saatine göre selam', () => {
    expect(greetingFor(new Date(2026, 11, 23, 9))).toBe('Günaydın');
    expect(greetingFor(new Date(2026, 11, 23, 14))).toBe('İyi günler');
    expect(greetingFor(new Date(2026, 11, 23, 20))).toBe('İyi akşamlar');
    expect(greetingFor(new Date(2026, 11, 23, 2))).toBe('İyi geceler');
  });
});

describe('ekler', () => {
  it('dosya parçası kimliğe döner; istek gövdesine yalnız eda-file kimlikleri girer', () => {
    const part = toFilePart({
      id: ID,
      name: 'taahhut.png',
      fileType: 'png',
      pageCount: null,
      chars: 10,
      ocr: true,
    });
    expect(part).toEqual({
      type: 'file',
      mediaType: 'image/png',
      filename: 'taahhut.png',
      url: `eda-file:${ID}`,
    });
    const msg = {
      id: ID,
      role: 'user',
      parts: [
        { type: 'text', text: 'Bu geçerli mi?' },
        part,
        { type: 'file', mediaType: 'image/png', url: 'https://kotu.example/x.png' },
      ],
    } as EdaUIMessage;
    expect(attachmentIdsOf(msg.parts)).toEqual([ID]);
    const body = ChatTurnRequest.parse(buildTurnRequest([msg], 'edai-flash'));
    expect(body.attachments).toEqual([ID]);
    expect(body.message?.parts).toEqual([{ type: 'text', text: 'Bu geçerli mi?' }]);
  });

  it('ad ön denetimi ve yapıştırılan görüntü adı', () => {
    for (const n of ['a.pdf', 'b.DOCX', 'c.txt', 'd.md', 'e.png', 'f.jpg', 'g.jpeg']) {
      expect(acceptsName(n)).toBe(true);
    }
    for (const n of ['a.exe', 'b.doc', 'c.udf', 'pdf']) expect(acceptsName(n)).toBe(false);
    expect(pastedName(new Date(2026, 11, 23, 9, 5), 'image/png')).toBe(
      'ekran-goruntusu-2026-12-23-0905.png',
    );
  });
});

describe('MCP yapılandırma metinleri', () => {
  const info = {
    url: 'http://127.0.0.1:8790/mcp',
    anahtar: 'abc_DEF-123',
    stdio: { command: '/usr/bin/node', args: ["/home/a b/Eda's/src/main.ts", '--mcp'] },
  };

  it('kabuk tırnaklama boşluk ve tek tırnakta güvenli', () => {
    expect(shellQuote('/usr/bin/node')).toBe('/usr/bin/node');
    expect(shellQuote("a b'c")).toBe(`'a b'\\''c'`);
  });

  it('Claude Desktop JSON ve Claude Code komutları', () => {
    expect(JSON.parse(desktopConfig(info))).toEqual({
      mcpServers: { 'eda-hukuk': { command: '/usr/bin/node', args: info.stdio.args } },
    });
    expect(claudeCodeStdio(info)).toBe(
      `claude mcp add eda-hukuk -- /usr/bin/node '/home/a b/Eda'\\''s/src/main.ts' --mcp`,
    );
    expect(claudeCodeHttp(info)).toBe(
      "claude mcp add --transport http eda-hukuk http://127.0.0.1:8790/mcp --header 'Authorization: Bearer abc_DEF-123'",
    );
  });
});

describe('citationWarnings (kopyala ve dilekçeye aktar)', () => {
  const base = {
    citationId: '00000000-0000-4000-8000-000000000000',
    raw: 'x',
    blocking: 'none' as const,
  };
  it('yalnız sorunlu künyeler uyarı alır; alıntı uyuşmazlığı ayrı metinle', () => {
    const w = citationWarnings([
      { ...base, ref: 'K1', status: 'verified' },
      { ...base, ref: 'K2', status: 'out_of_context', reason: 'quote_mismatch' },
      { ...base, ref: 'K3', status: 'not_found', reason: 'not_in_conversation', blocking: 'hard' },
      { ...base, ref: 'K4', status: 'pending' },
      { ...base, ref: 'K5', status: 'attested' },
      { ...base, status: 'not_found' },
    ]);
    expect([...w]).toEqual([
      ['K2', 'Alıntı kaynakta bulunamadı'],
      ['K3', 'Bu kaynak sohbette getirilmedi'],
      ['K4', 'Künye henüz doğrulanmadı'],
    ]);
  });
  it('aynı etiketin son denetimi geçerli', () => {
    const w = citationWarnings([
      { ...base, ref: 'K1', status: 'pending' },
      { ...base, ref: 'K1', status: 'verified' },
    ]);
    expect(w.size).toBe(0);
  });
  it('İstanbul günü: UTC gece yarısından önce ertesi gün olur', () => {
    expect(istanbulToday(new Date('2026-12-31T22:30:00Z'))).toBe('2027-01-01');
  });
});

describe('copyOptions: dilekçeye aktarılan yanıt kendi uyarılarını taşır', () => {
  it('yanıttaki data-citations uyarıya, gün İstanbul gününe çevrilir', () => {
    const m = {
      id: 'a1',
      role: 'assistant',
      parts: [
        { type: 'text', text: '"Uydurma alıntı" [K1].' },
        {
          type: 'data-citations',
          id: 'c',
          data: {
            final: true,
            citations: [
              {
                citationId: '00000000-0000-4000-8000-000000000001',
                ref: 'K1',
                raw: 'Y. 3. HD 2020/1 E.',
                status: 'out_of_context',
                reason: 'quote_mismatch',
                blocking: 'none',
              },
            ],
          },
        },
      ],
    } as unknown as EdaUIMessage;
    const o = copyOptions(m, new Date('2026-12-31T10:00:00Z'));
    expect([...(o.warnings ?? [])]).toEqual([['K1', 'Alıntı kaynakta bulunamadı']]);
    expect(o.untaggedKunyeToday).toBe('2026-12-31');
    // Çip de aynı gerekçeyi gösterir (önce "Bu sohbette getirilmedi" yazıyordu).
    expect(conversationStatuses([m]).get('K1')).toEqual({
      status: 'out_of_context',
      reason: 'quote_mismatch',
    });
  });
});

describe('karar arşivi ve okuyucu', () => {
  it('adres: ?kararlar ve ?karar=kaynak/kimlik; geçersizi yok sayılır', () => {
    expect(routeFromUrl('?kararlar')).toEqual({ kind: 'archive' });
    expect(routeFromUrl('?karar=bedesten/1000001')).toEqual({
      kind: 'decision',
      source: 'bedesten',
      documentId: '1000001',
    });
    expect(routeFromUrl('?karar=baska/1')).toBeNull();
    expect(routeFromUrl('?karar=bedesten/..%2Fx')).toBeNull();
    expect(routeFromUrl('?karar=bedesten')).toBeNull();
  });

  it('yanıtın kaynağa atfettiği alıntılar toplanır; karar kimliği kaynaktan okunur', () => {
    const m = {
      id: 'a',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          text: 'Kararda "kiralananın tesliminden sonra verilmesi gerekir" denmiştir [K1]. Ayrıca [K2].',
        },
      ],
    } as unknown as EdaUIMessage;
    expect([...quotesByRef([m])]).toEqual([
      ['K1', ['kiralananın tesliminden sonra verilmesi gerekir']],
    ]);
    const src = {
      ref: 'K1',
      kind: 'decision',
      sourceId: 'bedesten:1000001',
      shortKunye: 'Y. 3. HD',
      title: 't',
      origin: 'live',
      retrievedAt: '2026-12-31',
      relevance: 'high',
    } as SourceItem;
    expect(decisionKeyOf(src)).toEqual({ source: 'bedesten', documentId: '1000001' });
    expect(decisionKeyOf({ ...src, kind: 'legislation' } as SourceItem)).toBeNull();
    expect(decisionKeyOf({ ...src, sourceId: 'baska:1' })).toBeNull();
  });

  it('okuyucu: paragraflar, bulunan alıntının paragrafı, bulunamayan alıntı', () => {
    const karar = {
      source: 'bedesten' as const,
      document_id: '1',
      court: 'Yargıtay',
      chamber: null,
      esas_no: null,
      karar_no: null,
      decision_date: null,
      title: 't',
      url: 'https://mevzuat.adalet.gov.tr/ictihat/1',
      text_status: 'ok' as const,
      sections: [
        { no: 1, role: 'kunye', markdown: 'T.C. YARGITAY' },
        {
          no: 2,
          role: 'gerekce',
          markdown: 'Birinci paragraf.\n\nTaahhüt kiralananın tesliminden sonra verilmelidir.',
        },
      ],
    };
    const paras = decisionParagraphs(karar);
    expect(paras).toEqual([
      'T.C. YARGITAY',
      'Birinci paragraf.',
      'Taahhüt kiralananın tesliminden sonra verilmelidir.',
    ]);
    expect(
      locateQuotes(
        ['kiralananın tesliminden sonra', 'tahliye her durumda geçersizdir', 'kısa'],
        paras,
      ),
    ).toEqual([
      { quote: 'kiralananın tesliminden sonra', paragraphs: [2], found: true },
      { quote: 'tahliye her durumda geçersizdir', paragraphs: [], found: false },
    ]);
  });
});

describe('dava klasörü ekranı', () => {
  it('adres ?dosya=<uuid>', () => {
    expect(routeFromUrl(`?dosya=${ID}`)).toEqual({ kind: 'case', id: ID });
    expect(routeFromUrl('?dosya=yok')).toBeNull();
  });

  it('tarih durumu: geçmiş ve yapılmamış gecikti, 7 gün içi yaklaşıyor, yapılmış tamam', () => {
    const today = '2026-12-31';
    expect(dateState({ date: '2026-12-30', done: false }, today)).toBe('gecikti');
    expect(dateState({ date: '2026-12-30', done: true }, today)).toBe('tamam');
    expect(dateState({ date: '2026-12-31', done: false }, today)).toBe('yaklasiyor');
    expect(dateState({ date: '2027-01-07', done: false }, today)).toBe('yaklasiyor');
    expect(dateState({ date: '2027-01-08', done: false }, today)).toBe('ileri');
  });
});

describe('gönder öncesi kontrol ekranı', () => {
  it('kısaltılmış madde metni editörde boşluk farkı yok sayılarak bulunur', () => {
    expect(needleOf('  Yargıtay   9. HD E. 2020/1234…')).toBe('Yargıtay 9. HD E. 2020/1234');
    const texts = ['DAVACI : X', 'Nitekim Yargıtay 9.  HD E. 2020/1234 K. 2021/567 kararı'];
    expect(locateInTexts(texts, 'Yargıtay 9. HD E. 2020/1234 K.…')).toEqual({
      block: 1,
      start: 8,
      end: 8 + 'Yargıtay 9.  HD E. 2020/1234 K.'.length,
    });
    expect(locateInTexts(texts, 'olmayan metin')).toBeNull();
    expect(locateInTexts(texts, '…')).toBeNull();
  });

  it('rozet ve açıklama durumla uyumlu, karar bağlantısı okuyucuyu açar', () => {
    const karar = { kaynak: 'bedesten' as const, id: 'a/b 1', kunye: 'Y. 9. HD E. 2020/1234' };
    expect(
      precheckView({
        tur: 'kunye',
        metin: 'x',
        durum: 'farkli',
        karar,
        fark: ['karar', 'tarih'],
        dogru: { karar: '2021/567', tarih: '2021-03-12' },
      }).detail,
    ).toBe('Arşivdeki aynı kararda karar no 2021/567, tarih 12.03.2021 yazıyor. Künyeyi düzeltin.');
    expect(
      precheckView({ tur: 'kunye', metin: 'x', durum: 'farkli', karar, fark: ['esas'] }).detail,
    ).toBe('Arşivdeki kararla tutmayan: esas no. Künyeyi kontrol edin.');
    expect(precheckView({ tur: 'maske', metin: '[KISI_AB2C]' }).tone).toBe('danger');
    expect(precheckView({ tur: 'alinti', metin: 'x', durum: 'denetlenemedi' }).tone).toBe(
      'neutral',
    );
    expect(decisionHref(karar)).toBe('/?karar=bedesten/a%2Fb%201');
  });
});
