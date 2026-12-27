// Offline only. Write a separate candidate for strict format validation.
import { readFile, writeFile } from 'node:fs/promises';
const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error('Expected source file and new staging file');
const original = await readFile(source, 'utf8');
const lines = original.split('\n');
const styleKeys = ['keyVisible', 'valueVisible', 'rotation', 'color', 'fillColor', 'fontFamily',
  'fontSize', 'underline', 'italic', 'fontWeight', 'align'];
let style;
let changed = 0;
const output = lines.map((line) => {
  const offset = line.indexOf('||');
  if (offset < 0) return line;
  const header = JSON.parse(line.slice(0, offset));
  if (header.type === 'DOCHEAD') style = undefined;
  if (!['ATTR', 'PRIMITIVE', 'PREFERENCE'].includes(header.type)) return line;
  const body = JSON.parse(line.slice(offset + 2).replace(/\|?\r?$/, '') || "null");
  if (!body) return line;
  if (header.type === 'ATTR' && body.key === 'NO_CONNECT' && body.value === 'yes') {
    if (styleKeys.every((k) => k in body)) {
      style = Object.fromEntries(styleKeys.map((k) => [k, body[k]]));
      return line;
    }
    if (!style) throw new Error('Missing local NC style reference');
    for (const k of styleKeys) if (!(k in body)) body[k] = style[k];
  } else if (header.type === 'PRIMITIVE' && !('display' in body) &&
      /^\["PRIMITIVE","(DRC|PROHIBITEDREGION|BOARDSHAPE|PARTITION)",0\]$/.test(header.id)) {
    body.display = true;
  } else if (header.type === 'PREFERENCE' && !('preferenceConfig' in body)) {
    body.preferenceConfig = {};
  } else return line;
  changed++;
  return line.slice(0, offset + 2) + JSON.stringify(body) + (line.match(/\|?\r?$/)?.[0] ?? '');
});
await writeFile(destination, output.join('\n'), { flag: 'wx' });
console.log({ destination, changed });
