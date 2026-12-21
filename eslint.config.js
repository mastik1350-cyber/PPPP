const globals = require('globals');

// Catches undefined names, use-before-define at load time and const reassignment: the mistakes a module split can introduce.
module.exports = [
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: {
      'no-undef': 'error',
      'no-redeclare': 'error',
      'no-const-assign': 'error',
      'no-dupe-keys': 'error',
      'no-use-before-define': ['error', { functions: false, classes: false, variables: false }],
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }]
    }
  },
  // code that runs inside the browser page (page.evaluate)
  { files: ['src/browser/webbrowse.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } }
];
