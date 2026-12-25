import { readFile } from 'node:fs/promises';

import { compareWorkerAllocations } from './research/image-accounting';

async function main(): Promise<void> {
  const [filename] = process.argv.slice(2);
  if (!filename) throw new Error('Provide a JSON file for one complete Worker observation window');
  const input: unknown = JSON.parse(await readFile(filename, 'utf8'));
  console.log(JSON.stringify(compareWorkerAllocations(input), null, 2));
}
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Worker window could not be compared');
    process.exitCode = 1;
  });
}
