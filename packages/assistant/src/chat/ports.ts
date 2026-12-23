// Sohbet motorunun dış bağımlılık sözleşmeleri (port). Gerçeklemeler uygulamadadır: kurumsal api'de
// PostgreSQL + RLS (ekler, platform anahtarı kapısı), kişisel uygulamada yerel depo. Motor bunları bilmez.
import type { YargiMcpClient } from '@eda/ai/mcp';
import type { ChatActor } from './persistence.ts';

/** Paylaşılan, tembel bağlanan yargi-mcp istemcisi (sohbet araçları, Karar Arşivi, Mevzuat, Künye). */
export type McpClientProvider = () => Promise<YargiMcpClient>;

export interface PlatformTurnActor {
  readonly orgId: string;
  readonly userId: string;
}

export interface PlatformTurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly status: 'success' | 'error' | 'timeout' | 'stopped';
}

export interface PlatformTurnStart {
  readonly modelAlias: 'edai-flash' | 'edai-pro';
  readonly conversationId: string | null;
  readonly requestId: string | null;
}

export interface PlatformTurnHandle {
  /** Rezervasyonu kapatır (gerçek kullanım veya iade); ikinci çağrı etkisizdir. */
  finish(usage: PlatformTurnUsage): Promise<void>;
}

/** Platform ortak anahtarı kapısı (yalnız kurumsal): sınırları atomik denetler ve rezervasyonu yazar. */
export interface PlatformKeyGate {
  begin(actor: PlatformTurnActor, start: PlatformTurnStart): Promise<PlatformTurnHandle>;
}

export interface ResolvedAttachment {
  readonly fileId: string;
  readonly name: string;
  readonly fileType: string;
  readonly mimeType: string;
  readonly text: string;
  readonly pageCount: number | null;
  readonly pageOffsets: readonly number[];
  /** Yükleme günü (Europe/Istanbul değil, UTC tarih; kaynak `retrievedAt`). */
  readonly uploadedOn: string;
}

export interface ChatAttachments {
  resolve(
    actor: ChatActor,
    conversationId: string,
    ids: readonly string[],
  ): Promise<ResolvedAttachment[]>;
  /**
   * Bu sohbete daha önce bağlanmış ekler (takip sorusu bağlamı): hata FIRLATMAZ, yalnız hâlâ
   * kullanılabilir olanları döner (silinen/erişilemeyen ek sessizce düşer; sohbet kilitlenmez).
   */
  resolveBound(
    actor: ChatActor,
    conversationId: string,
    ids: readonly string[],
  ): Promise<ResolvedAttachment[]>;
}
