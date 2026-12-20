/**
 * The project around a `.jot` file: its `jotl.config.jot` (D15) and the
 * breakpoint names it declares.
 */

import { existsSync, readFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';

export const CONFIG_FILE = 'jotl.config.jot';

export interface ProjectConfig {
  path: string;
  text: string;
}

/** The file path of a `file:` URI; `undefined` for unsaved buffers and other schemes. */
export function uriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file:')) return undefined;
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

/** The nearest `jotl.config.jot` at or above the file's folder, as the CLI finds it. */
export function findProjectConfig(filePath: string): ProjectConfig | undefined {
  let dir = dirname(filePath);
  for (;;) {
    const candidate = join(dir, CONFIG_FILE);
    if (candidate !== filePath && existsSync(candidate)) {
      try {
        return { path: candidate, text: readFileSync(candidate, 'utf8') };
      } catch {
        return undefined;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function isConfigFile(filePath: string | undefined): boolean {
  return filePath !== undefined && basename(filePath) === CONFIG_FILE;
}

/** Breakpoint names declared in `breakpoints { name: 768px }` sections of these texts. */
export function declaredBreakpoints(...texts: (string | undefined)[]): string[] {
  const names = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const section of text.matchAll(/breakpoints\s*\{([^}]*)\}/g)) {
      for (const m of section[1].matchAll(/([A-Za-z_][\w-]*)\s*:/g)) names.add(m[1]);
    }
  }
  return [...names];
}

/**
 * Sample data for a screen: `x.data.json` next to `x.jot` (D44), or
 * `undefined` when there is none or it is not valid JSON.
 */
export function loadSample(filePath: string): unknown {
  if (!filePath.endsWith('.jot')) return undefined;
  const dataPath = filePath.slice(0, -'.jot'.length) + '.data.json';
  if (!existsSync(dataPath)) return undefined;
  try {
    return JSON.parse(readFileSync(dataPath, 'utf8'));
  } catch {
    return undefined;
  }
}
