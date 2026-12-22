import { ErrorText } from '@/lib/error-text.js';

describe('ErrorText', () => {
  it('[when]:an error is described, [then]:result is its name and message', () => {
    expect(ErrorText.of(new TypeError('bad input'))).toBe('TypeError: bad input');
  });

  it('[when]:an error has causes, [then]:result lists each cause after the error', () => {
    const error = new Error('outer', { cause: new RangeError('inner') });
    expect(ErrorText.of(error)).toBe('Error: outer <- caused by RangeError: inner');
  });

  it('[when]:a cause chain is longer than five, [then]:result stops at five entries', () => {
    const chain = [1, 2, 3, 4, 5, 6].reduceRight<Error | undefined>(
      (cause, n) => new Error(`e${n}`, { cause }),
      undefined,
    );
    expect(ErrorText.of(chain).split(' <- caused by ')).toHaveLength(5);
  });

  it('[when]:a non-error is thrown, [then]:result names its type without its value', () => {
    expect(ErrorText.of('secret text')).toBe('non-error thrown (string)');
  });
});
