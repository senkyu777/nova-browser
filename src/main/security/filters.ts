import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { readFileSync, writeFileSync } from 'node:fs';
import type { FilterJob } from './filter-lists';

// Отдельный процесс: разбор списков занимает полсекунды, и окно в это время не замирает.
process.parentPort.once('message', ({ data }: { data: FilterJob }) => {
  const read = (files: string[]): string => files.map((f) => readFileSync(f, 'utf8')).join('\n');
  const engine = ElectronBlocker.parse(read(data.texts), { enableCompression: false });
  const resources = readFileSync(data.resources, 'utf8');
  engine.updateResources(resources, String(resources.length));
  writeFileSync(data.out, engine.serialize());
  // Без рекламных фильтров: прятать на странице нечего, нужны только сетевые правила.
  const light = ElectronBlocker.parse(read(data.trackers), { enableCompression: false, loadCosmeticFilters: false });
  light.updateResources(resources, String(resources.length));
  writeFileSync(data.light, light.serialize());
  process.exit(0);
});
