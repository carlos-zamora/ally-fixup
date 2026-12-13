import jsxA11y from "eslint-plugin-jsx-a11y";

export default [
  { ignores: ["dist/**"] },
  {
    files: ["src/**/*.{js,jsx}"],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    ...jsxA11y.flatConfigs.recommended,
  },
];
