// Kişisel arayüzün saf işlevleri: istek gövdesi (sunucu sözleşmesine uyar), akış hatası okuma, adres
// çubuğundaki sohbet kimliği, kaynak künyesi metinleri, güvenli bağlantı, tema ve karşılama.
import { ChatTurnRequest, type SourceItem } from '@eda/contracts/stream';
import { describe, expect, it } from 'vitest';
import { conversationIdFromUrl } from '../src/features/app.tsx';
import {
  buildRegenerate,
  buildTurnRequest,
  turnErrorOf,
} from '../src/features/chat/chat-screen.tsx';
import {
  conversationSources,
  conversationStatuses,
  type EdaUIMessage,
  maskedCountOf,
  splitMessageText,
} from '../src/lib/chat-types.ts';
import { greetingFor } from '../src/lib/greeting.ts';
import { parseTheme } from '../src/lib/prefs.ts';
import { accessDateOf, chipLabel, chipMeta, portalName, safeHref } from '../src/lib/sources.ts';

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
    expect(conversationStatuses([m]).get('K1')).toBe('verified');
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
