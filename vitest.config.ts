import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // 組み込みデータ（約 8,000 語）の投入を伴うテストは、CI の遅い実行環境で 5 秒を超えることがある
    testTimeout: 30000,
  },
});
