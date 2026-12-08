import fs from 'node:fs';

const tokens = JSON.parse(fs.readFileSync(new URL('../tokens/quasar.json', import.meta.url), 'utf8'));
function flatten(node, prefix = []) {
  if ('$value' in node) {
    const value = String(node.$value).replace(/\{([^}]+)\}/g, (_, ref) => `var(--quasar-${ref.replaceAll('.', '-')})`);
    return [`  --quasar-${prefix.join('-')}: ${value};`];
  }
  return Object.entries(node).filter(([name]) => !name.startsWith('$')).flatMap(([name, value]) => flatten(value, [...prefix, name]));
}
const {dark, ...light} = tokens;
const declarations = flatten(light);
const darkDeclarations = flatten(dark, ['semantic']);
fs.writeFileSync(new URL('../public/tokens.css', import.meta.url),
  `/* Generated from tokens/quasar.json by scripts/build-ui-tokens.mjs. */\n:root {\n${declarations.join('\n')}\n}\nhtml[data-theme=dark] {\n${darkDeclarations.join('\n')}\n}\n`);
console.log(`Built ${declarations.length + darkDeclarations.length} QuasarAPI design tokens`);
