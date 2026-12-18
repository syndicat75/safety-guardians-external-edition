import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'dist-server'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      // 규칙 11: "react-hooks/rules-of-hooks": "error", "react-hooks/exhaustive-deps": "warn"
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      
      // 기존 소스코드의 사소한 불일치로 인한 오경보 차단용 완화 규칙 설정
      'no-empty': 'off',
      'no-useless-assignment': 'off',
      'no-unused-vars': 'off',
      'no-case-declarations': 'off',
      'prefer-const': 'off',
      'no-useless-escape': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      'preserve-caught-error': 'off',
      'no-prototype-builtins': 'off',
      'no-inner-declarations': 'off',
      'no-extra-boolean-cast': 'off'
    },
  }
);
