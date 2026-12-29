import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { readFileSync, writeFileSync } from 'node:fs';
import type { FilterJob } from './filter-lists';

// Отдельный процесс: разбор списков занимает полсекунды, и окно в это время не замирает.
process.parentPort.once('message', ({ data }: { data: FilterJob }) => {
  const engine = ElectronBlocker.parse(data.texts.map((f) => readFileSync(f, 'utf8')).join('\n'), { enableCompression: false });
  const resources = readFileSync(data.resources, 'utf8');
  engine.updateResources(resources, String(resources.length));
  writeFileSync(data.out, engine.serialize());
  process.exit(0);
});
