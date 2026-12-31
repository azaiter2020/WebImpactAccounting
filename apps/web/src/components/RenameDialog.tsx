'use client';

import { FormDialog } from './FormDialog';
import { useLocale } from './LocaleProvider';

/** The window for changing a record's name. */
export function RenameDialog({ code, label, name, busy, onChange, onSave, onClose }: {
  code: string; label: string; name: string; busy: boolean;
  onChange: (name: string) => void; onSave: (name: string) => void; onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <FormDialog title={`${t('stk.wh.rename')} ${code}`} onClose={onClose}>
      <form className="form single" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
        <div className="field">
          <label htmlFor="rename-name">{label}</label>
          <input id="rename-name" value={name} maxLength={255} onChange={(e) => onChange(e.target.value)} />
        </div>
        <div className="actions">
          <button className="button" type="submit" disabled={busy || !name.trim()}>{t('stk.wh.saveName')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('stk.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}
