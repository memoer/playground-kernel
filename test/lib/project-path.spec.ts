import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectPath } from '@/lib/project-path.js';

describe('projectPath', () => {
  it('[when]:no segment is given, [then]:returns the folder that holds package.json', () => {
    expect(existsSync(join(ProjectPath.resolve(), 'package.json'))).toBe(true);
  });

  it('[when]:segments are given, [then]:joins them under the project folder', () => {
    expect(ProjectPath.resolve('resources', 'sql')).toBe(join(ProjectPath.resolve(), 'resources', 'sql'));
    expect(existsSync(ProjectPath.resolve('resources', 'sql'))).toBe(true);
  });
});
