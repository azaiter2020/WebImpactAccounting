'use client';

import { errorText } from '../lib/api-error';
import { LogOut, Monitor, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { describeAgent, listDevices, localTime as when, signOutDevice, signOutOtherDevices, type Device } from '../lib/devices';
import { useLocale } from './LocaleProvider';

const MOBILE = new Set(['iOS', 'Android']);

/**
 * Security › Signed-in devices: where the account is signed in now, with this device
 * marked, and a way to sign out any other one or all of them. Signing a device out
 * ends its session at once (the API refuses its next request).
 */
export function SignedInDevices({ token }: Readonly<{ token: string }>) {
  const { t } = useLocale();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setDevices(await listDevices(token));
    } catch (e) {
      setError(errorText(e, t, t('dev.loadErr')));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  const name = (device: Device) => {
    const { browser, system } = describeAgent(device.userAgent);
    if (browser && system) return t('dev.on', { browser, system });
    return browser ?? system ?? t('dev.unknown');
  };

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const said = await work();
      await load();
      setNotice(said);
    } catch (e) {
      setError(errorText(e, t, t('dev.endErr')));
    } finally {
      setBusy(false);
    }
  }

  const others = devices?.filter((d) => !d.current) ?? [];

  return (
    <section className="panel narrow-panel" aria-labelledby="sec-devices">
      <h2 id="sec-devices">{t('dev.title')}</h2>
      <p className="muted">{t('dev.intro')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      {devices === null && !error && <p className="muted">{t('dev.loading')}</p>}
      {devices !== null && (
        <ul className="key-list device-list">
          {devices.map((device) => {
            const label = name(device);
            const Icon = MOBILE.has(describeAgent(device.userAgent).system ?? '') ? Smartphone : Monitor;
            return (
              <li key={device.id}>
                <div className="key-row">
                  <Icon size={18} aria-hidden="true" className="key-icon" />
                  <span className="key-name">
                    <strong>
                      <bdi>{label}</bdi>
                      {device.current && <span className="status this-device">{t('dev.this')}</span>}
                    </strong>
                    <span className="muted">{t('dev.meta', { since: when(device.createdAt), when: when(device.lastUsedAt) })}</span>
                    {(device.companyName || device.ip) && (
                      <span className="muted">
                        <bdi>{device.companyName && device.ip
                          ? t('dev.where', { company: device.companyName, ip: device.ip })
                          : device.companyName ?? device.ip}</bdi>
                      </span>
                    )}
                  </span>
                  {!device.current && (
                    <button className="button secondary device-out" type="button" disabled={busy}
                      aria-label={t('dev.signOutName', { name: label })}
                      onClick={() => void run(async () => {
                        await signOutDevice(token, device.id);
                        return t('dev.signedOut', { name: label });
                      })}>
                      <LogOut size={15} aria-hidden="true" /> {t('dev.signOut')}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {devices !== null && (others.length === 0 ? (
        <p className="muted">{t('dev.none')}</p>
      ) : (
        <button className="button secondary" type="button" disabled={busy}
          onClick={() => void run(async () => t('dev.othersDone', { n: await signOutOtherDevices(token) }))}>
          <LogOut size={16} aria-hidden="true" /> {t('dev.signOutOthers')}
        </button>
      ))}
    </section>
  );
}
