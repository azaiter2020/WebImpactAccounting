'use client';

import { Fragment } from 'react';
import { changedFields, valueText, type AuditDetail } from '../lib/audit';
import { useLocale } from './LocaleProvider';

/** One audit event opened: who acted and from where, what changed (before and after), and its hash. */
export function AuditEventDetail({ detail }: { detail: AuditDetail }) {
  const { t } = useLocale();
  const fields = changedFields(detail);
  const showBefore = detail.beforeState !== null;
  const showAfter = detail.afterState !== null;
  const facts: Array<[string, string | null]> = [
    [t('aud.d.email'), detail.actorEmail],
    [t('aud.d.ip'), detail.actorIp],
    [t('aud.d.device'), detail.actorUserAgent],
    [t('aud.d.record'), detail.subjectId],
    [t('aud.d.request'), detail.correlationId],
    [t('aud.d.sequence'), String(detail.sequence)],
  ];
  const metadata = Object.entries(detail.metadata ?? {});
  return (
    <div className="audit-event">
      <dl className="audit-facts">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <Fragment key={k}><dt>{k}</dt><dd><bdi dir="ltr">{v}</bdi></dd></Fragment>
        ))}
        {metadata.map(([k, v]) => (
          <Fragment key={`m-${k}`}><dt><bdi dir="ltr">{k}</bdi></dt><dd><bdi dir="ltr">{valueText(v)}</bdi></dd></Fragment>
        ))}
      </dl>
      {fields.length === 0 ? <p className="muted">{t('aud.noFields')}</p> : (
        <div className="table-wrap">
          <table className="audit-fields">
            <thead>
              <tr>
                <th>{t('aud.col.field')}</th>
                {showBefore && <th>{t('aud.col.before')}</th>}
                {showAfter && <th>{t('aud.col.after')}</th>}
              </tr>
            </thead>
            <tbody>
              {fields.map((f) => (
                <tr key={f.field}>
                  <td><code dir="ltr">{f.field}</code></td>
                  {showBefore && <td><bdi dir="ltr">{valueText(f.before)}</bdi></td>}
                  {showAfter && <td><bdi dir="ltr">{valueText(f.after)}</bdi></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted audit-hash"><bdi dir="ltr">{t('aud.hash')}: {detail.rowHash}</bdi></p>
    </div>
  );
}
