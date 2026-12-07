import { describe, expect, it } from '@jest/globals';
import { maskPhone } from '../../src/shared/logger.js';
import { captureLogger } from '../helpers/testEnv.js';

describe('maskPhone', () => {
  it.each([
    ['0771234551', '07******51'],
    ['+94 77 123 4551', '94*******51'],
    ['1234', '****'],
    ['', ''],
  ])('masks %s as %s', (input, expected) => {
    expect(maskPhone(input)).toBe(expected);
  });

  it('redacts non-string values', () => {
    expect(maskPhone({ a: 1 })).toBe('[REDACTED]');
  });
});

describe('logger redaction', () => {
  it('masks phone numbers and redacts secrets at any common nesting depth', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        phoneNumber: '0771234551',
        recording: { phoneNumber: '0711111199', id: 'r1' },
        password: 'hunter2',
        refreshToken: 'rt-abc',
        body: { accessToken: 'at-xyz' },
        req: { headers: { authorization: 'Bearer at-xyz', cookie: 'sid=1' } },
      },
      'test',
    );
    const out = lines().join('\n');
    expect(out).toContain('07******51');
    expect(out).toContain('07******99');
    expect(out).not.toContain('0771234551');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('rt-abc');
    expect(out).not.toContain('at-xyz');
    expect(out).not.toContain('sid=1');
  });
});
