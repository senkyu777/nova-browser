import { ipcMain, type Session } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { getDomain } from 'tldts';
import { hostOf, isSignIn } from '../address';
import { scriptWhile } from '../page-script';
import type { SettingsStore } from '../settings';

/** Проверки «вы не робот» сами изучают браузер: искажения они приняли бы за подделку. */
const CHECKS = /(^|\.)(challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|arkoselabs\.com|funcaptcha\.com|smartcaptcha\.yandexcloud\.net|captcha-api\.yandex\.ru)$/;

/**
 * Защита от отпечатка. У каждого сайта свои крошечные искажения рисунков и звука, новые при
 * каждом запуске: узнать человека на другом сайте или завтра по ним нельзя.
 */
export function installFingerprintGuard(sessions: Session[], settings: SettingsStore): void {
  const secret = randomBytes(16);
  // Пока защита выключена, на страницах нет даже этого скрипта.
  scriptWhile(sessions, settings, 'fingerprint.js', () => settings.data.protection.fingerprint);

  /** Число, от которого зависят искажения на этой странице. 0: защита здесь выключена. */
  const seedFor = (own: string, page: string): number => {
    const host = hostOf(page);
    if (!host || isSignIn(page) || isSignIn(own) || CHECKS.test(hostOf(own)) || /^https:\/\/www\.google\.com\/recaptcha\//.test(own) || !settings.isOn('fingerprint', host)) return 0;
    return createHash('sha256').update(secret).update(getDomain(host) ?? host).digest().readUInt32LE(0) || 1;
  };
  ipcMain.on('nova:fingerprint', (event, url: unknown, top: unknown) => {
    let seed = 0;
    try {
      seed = seedFor(String(url), top === true ? String(url) : (event.senderFrame?.top?.url ?? event.sender.getURL()));
    } catch {
      /* вкладка уже закрыта */
    }
    // Ответ уходит странице сразу при записи, поэтому пишем его один раз.
    event.returnValue = seed;
  });
}
