import { createHash } from 'node:crypto';
import { AccessKey } from '@/lib/access-key.js';

describe('AccessKey', () => {
  describe('hash', () => {
    it('[when]:a key is hashed, [then]:result is SHA-256 in lowercase hex', () => {
      const key = 'bak_stg_example';
      expect(AccessKey.hash(key)).toBe(createHash('sha256').update(key).digest('hex'));
      expect(AccessKey.hash(key)).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('fromAuthorizationHeader', () => {
    it('[when]:header is a Bearer token, [then]:returns the token', () => {
      expect(AccessKey.fromAuthorizationHeader('Bearer bak_stg_abc')).toBe('bak_stg_abc');
    });

    it('[when]:scheme is lower case, [then]:returns the token', () => {
      expect(AccessKey.fromAuthorizationHeader('bearer bak_stg_abc')).toBe('bak_stg_abc');
    });

    it.each([undefined, '', 'Bearer', 'Bearer ', 'Basic bak_stg_abc', 'Bearer a b', 'bak_stg_abc'])(
      '[when]:header is %j, [then]:returns null',
      (header) => {
        expect(AccessKey.fromAuthorizationHeader(header)).toBeNull();
      },
    );
  });
});
