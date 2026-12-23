import base from '@eda/config/vitest/node';
import { defineConfig, mergeConfig } from 'vitest/config';

// Next tsconfig'i `jsx: preserve` kullanır; bileşen testleri için otomatik JSX çalışma zamanı.
export default mergeConfig(base, defineConfig({ oxc: { jsx: { runtime: 'automatic' } } }));
