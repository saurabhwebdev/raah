import { describe, it, expect } from 'vitest';
import { name } from './index';

describe('domain', () => {
  it('exports its package name', () => {
    expect(name).toBe('@raah/domain');
  });
});
