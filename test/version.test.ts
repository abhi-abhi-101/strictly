import { describe, it, expect } from 'vitest';
import { version } from '../src/version.js';

describe('Version', () => {
  it('should be 0.1.0', () => {
    expect(version).toBe('0.1.0');
  });
});
