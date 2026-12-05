import { describe, expect, it } from 'vitest';
import { shouldUseAndroidPhoneUX } from './androidPresentation';

describe('Android-only presentation switch', () => {
  it('uses the Android presentation in the native Android app', () => {
    expect(shouldUseAndroidPhoneUX(true, '')).toBe(true);
    expect(shouldUseAndroidPhoneUX(true, '', false)).toBe(false);
  });

  it('enables the Android preview only with the explicit preview query', () => {
    expect(shouldUseAndroidPhoneUX(false, '?android-ux=preview')).toBe(true);
    expect(shouldUseAndroidPhoneUX(false, '?android-ux=preview', false)).toBe(false);
    expect(shouldUseAndroidPhoneUX(false, '?android-ux=3')).toBe(false);
  });

  it('leaves desktop responsive layouts on their existing presentation', () => {
    expect(shouldUseAndroidPhoneUX(false, '')).toBe(false);
    expect(shouldUseAndroidPhoneUX(false, '?android-ux=preview&theme=dark')).toBe(true);
  });
});
