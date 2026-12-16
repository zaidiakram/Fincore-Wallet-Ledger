import { describe, expect, it } from 'vitest';
import { formatInr, rupeesToPaise } from './money';

describe('formatInr', () => {
  it('shows paise as rupees with Indian digit grouping', () => {
    expect(formatInr('10000050')).toBe('₹1,00,000.50');
    expect(formatInr('123456789')).toBe('₹12,34,567.89');
    expect(formatInr('0')).toBe('₹0.00');
    expect(formatInr('-12345')).toBe('-₹123.45');
  });
  it('shows a dash for missing or invalid values', () => {
    expect(formatInr(null)).toBe('-');
    expect(formatInr('12.5')).toBe('-');
  });
});

describe('rupeesToPaise', () => {
  it('turns what a person types into paise, without floating point', () => {
    expect(rupeesToPaise('500')).toBe('50000');
    expect(rupeesToPaise('500.5')).toBe('50050');
    expect(rupeesToPaise(' 0.01 ')).toBe('1');
    expect(rupeesToPaise('0.29')).toBe('29');
  });
  it('rejects zero, negatives, too many decimals and text', () => {
    for (const bad of ['0', '0.00', '-5', '12.345', 'abc', '', '1e3']) expect(rupeesToPaise(bad)).toBeNull();
  });
});