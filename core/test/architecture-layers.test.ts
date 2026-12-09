import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, '..', 'src');

async function collectTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectTsFiles(full)));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function extractImports(source: string): string[] {
  const specs: string[] = [];
  const re = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    if (m[1]) specs.push(m[1]);
  }
  return specs;
}

describe('P2 架构分层依赖守卫（向下单向依赖）', () => {
  it('Layer ① model/ 与 kernel/ir/ 零 Node 依赖且不依赖上层', async () => {
    const files = [
      ...(await collectTsFiles(path.join(srcRoot, 'model'))),
      ...(await collectTsFiles(path.join(srcRoot, 'kernel', 'ir'))),
    ];
    for (const file of files) {
      const imports = extractImports(await fs.readFile(file, 'utf8'));
      for (const spec of imports) {
        expect(spec, `${file} 不得引入 node:*`).not.toMatch(/^node:/);
        expect(spec, `${file} 不得向上依赖`).not.toMatch(/(services|expose|host|store|engine)\//);
      }
    }
  });

  it('Layer ② engine/ 纯计算层不依赖 node:*、store/、host/、services/、expose/', async () => {
    const files = await collectTsFiles(path.join(srcRoot, 'engine'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const imports = extractImports(await fs.readFile(file, 'utf8'));
      for (const spec of imports) {
        expect(spec, `${file} 不得引入 node:*`).not.toMatch(/^node:/);
        expect(spec, `${file} 不得依赖 store/host/services/expose`).not.toMatch(
          /(store|host|services|expose)\//,
        );
      }
    }
  });

  it('Layer ⑤ services/ 不反向依赖 expose/ 层', async () => {
    const files = await collectTsFiles(path.join(srcRoot, 'services'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const imports = extractImports(await fs.readFile(file, 'utf8'));
      for (const spec of imports) {
        expect(spec, `${file} 不得依赖 expose/`).not.toMatch(/expose\//);
      }
    }
  });
});
