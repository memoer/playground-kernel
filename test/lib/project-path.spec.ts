import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { projectPath } from '@/lib/project-path.js';

describe('projectPath', () => {
  it('[when]:no segment is given, [then]:returns the folder that holds package.json', () => {
    expect(existsSync(join(projectPath(), 'package.json'))).toBe(true);
  });

  it('[when]:segments are given, [then]:joins them under the project folder', () => {
    expect(projectPath('resources', 'sql')).toBe(join(projectPath(), 'resources', 'sql'));
    expect(existsSync(projectPath('resources', 'sql'))).toBe(true);
  });
});
