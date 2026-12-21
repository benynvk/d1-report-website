import { describe, expect, it } from 'vitest';
import { withoutProjectPrefix } from '../lib/format';

describe('withoutProjectPrefix', () => {
  const url = 'https://offspringdigital.teamwork.com/app/tasks/46297195';
  it('drops the project name typed up front, one letter off allowed', () => {
    expect(withoutProjectPrefix(`Visbl - ${url} - Intergrate on local only`, 'Visibl')).toBe(`${url} - Intergrate on local only`);
    expect(withoutProjectPrefix('Visible: Fix login', 'Visibl')).toBe('Fix login');
    expect(withoutProjectPrefix('visibl Fix login', 'Visibl')).toBe('Fix login');
    expect(withoutProjectPrefix('The Yard | Deploy', 'The Yard')).toBe('Deploy');
  });
  it('keeps text that does not start with the project', () => {
    expect(withoutProjectPrefix('Fix login', 'Visibl')).toBe('Fix login');
    expect(withoutProjectPrefix('Vision board', 'Visibl')).toBe('Vision board');
    expect(withoutProjectPrefix('D2 - x', 'D1')).toBe('D2 - x');
  });
});
