export function shouldUseAndroidPhoneUX(nativeAndroid: boolean, search: string, phoneViewport = true): boolean {
  if (!phoneViewport) return false;
  if (nativeAndroid) return true;
  return new URLSearchParams(search).get('android-ux') === 'preview';
}
