import { readFile } from 'node:fs/promises';

const { inputs } = JSON.parse(await readFile('dist/airelay-web/stats.json', 'utf8'));
const paths = Object.keys(inputs);
if (!paths.length || paths.some(path => /(^|\/)_(mock)\/(?!core\/providers\.ts$)|environment\.pages\.ts$/.test(path))) {
  throw new Error('Expected a production build without mock implementations or preview configuration');
}
