import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectPath } from '@/lib/project-path.js';

describe('projectPath', () => {
  it('[when]:no segment is given, [then]:returns the folder that holds package.json', () => {
    const manifest = join(ProjectPath.resolve(), 'package.json');

    expect(existsSync(manifest)).toBe(true);
  });

  it('[when]:segments are given, [then]:joins them under the project folder', () => {
    const root = ProjectPath.resolve();

    const sqlFolder = ProjectPath.resolve('resources', 'sql');

    expect(sqlFolder).toBe(join(root, 'resources', 'sql'));
    expect(existsSync(sqlFolder)).toBe(true);
  });
});
