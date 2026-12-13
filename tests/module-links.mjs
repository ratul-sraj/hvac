// Link the browser entry point without executing DOM code or starting a browser.
import {SourceTextModule} from 'node:vm';
import {readFileSync} from 'node:fs';
const modules = new Map();
function load(url) {
  if (!modules.has(url.href)) {
    modules.set(url.href, new SourceTextModule(readFileSync(url, 'utf8'), {identifier: url.href}));
  }
  return modules.get(url.href);
}
const app = load(new URL('../js/app.js', import.meta.url));
await app.link((specifier, parent) => load(new URL(specifier, parent.identifier)));
console.log('Linked', modules.size, 'browser modules');
