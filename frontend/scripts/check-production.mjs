import { glob, readFile } from 'node:fs/promises';

const root = 'dist/airelay-web';
const files = await Array.fromAsync(glob(root + '/**/stats.json'));
if (files.length !== 1) throw new Error('Missing or ambiguous production build statistics');
const { inputs } = JSON.parse(await readFile(files[0], 'utf8'));
const paths = Object.keys(inputs);
if (
  !paths.length ||
  paths.some((path) => /(^|\/)_mock\/(?!core\/providers\.ts$)|environment\.pages\.ts$/.test(path))
) {
  throw new Error(
    'Expected a production build without mock implementations or preview configuration',
  );
}
for await (const file of glob(root + '/browser/**/*.js')) {
  const code = await readFile(file, 'utf8');
  if (code.includes('Sign in with the demo account') || code.includes('MOCK_ROUTE_NOT_FOUND')) {
    throw new Error('Preview content found in production');
  }
}
