import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export class ProjectPath {
  public static resolve(...segments: string[]): string {
    let folder = import.meta.dirname;
    while (!existsSync(join(folder, 'package.json'))) {
      const parent = dirname(folder);
      if (parent === folder) {
        throw new Error('package.json not found above ' + import.meta.dirname);
      }
      folder = parent;
    }
    return join(folder, ...segments);
  }
}
