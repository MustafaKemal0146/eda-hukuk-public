// Araştırma yüzeyi (Karar Arşivi + Mevzuat) bağımlılıkları. /: kimlik ve DB gelene dek
// yalnız development/test'te kurulur; canlı kaynak paylaşılan yargi-mcp istemcisidir.
import { buildResearchDeps, type ResearchDeps } from '@eda/assistant/research';
import type { LiveSource } from '@eda/assistant/research/sources';
import type { ApiConfig } from '../config/load.ts';

export { buildResearchDeps, type ResearchDeps };

export function createResearchDeps(
  config: ApiConfig,
  source: LiveSource,
  uuid: () => string,
): ResearchDeps | undefined {
  const edaEnv = config.env.EDA_ENV;
  if (edaEnv !== 'development' && edaEnv !== 'test') return undefined;
  return buildResearchDeps(source, { uuid });
}
