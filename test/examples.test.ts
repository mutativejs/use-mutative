import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('the TypeScript examples in the API docs match the tested code', async () => {
  const source = readFileSync(resolve(__dirname, '../src/index.ts'), 'utf8');
  const examples = import.meta.glob('./index.*.snap.ts');
  const snippets = [...source.matchAll(/^ \* ```ts\r?\n([\s\S]*?)^ \* ```/gm)];
  expect(snippets.length).toBeGreaterThan(0);
  expect(snippets).toHaveLength(Object.keys(examples).length);

  for (const [index, [, snippet]] of snippets.entries()) {
    const file = `./index.${index}.snap.ts`;
    expect(readFileSync(resolve(__dirname, file), 'utf8')).toBe(
      snippet.replace(/^ \* ?/gm, '')
    );
    await examples[file]();
  }
});
