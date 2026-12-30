import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['dist'] },
  tseslint.configs.strictTypeChecked,
  { languageOptions: { parserOptions: { projectService: { allowDefaultProject: ['eslint.config.js'] } } } },
  {
    files: ['test/**'],
    // node:test returns a promise that nobody has to await.
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  },
);
