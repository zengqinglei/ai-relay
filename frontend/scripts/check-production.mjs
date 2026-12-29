import { glob, readFile } from 'node:fs/promises';

const root = 'dist/airelay-web';
const paths = new Set();
for await (const file of glob(root + '/browser/**/*.js.map')) {
  const { sources } = JSON.parse(await readFile(file, 'utf8'));
  for (const path of sources) paths.add(path);
}
if (
  !paths.size ||
  [...paths].some((path) =>
    /(^|\/)_mock\/(?!core\/providers\.ts$)|environment\.pages\.ts$/.test(path),
  )
) {
  throw new Error(
    'Expected a production build without mock implementations or preview configuration',
  );
}
const labels = JSON.parse(await readFile('_mock/data/preview-label.json', 'utf8'));
const markers = [
  'MOCK_ROUTE_NOT_FOUND',
  ...Object.values(labels).flatMap(({ badgeTag, ...language }) => Object.values(language)),
];
for await (const file of glob(root + '/browser/**/*.{js,json,html}')) {
  const code = await readFile(file, 'utf8');
  if (markers.some((marker) => code.includes(marker))) {
    throw new Error('Preview content found in production');
  }
}
