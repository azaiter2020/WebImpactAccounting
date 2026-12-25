'use client';

import { errorText } from '../lib/api-error';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatAmount } from '../lib/amounts';
import {
  SUBLEDGER_SCREEN, checklistProgress, fetchChecklist, stepNote, signOffStep, stateLabel, stepStatusLabel, stepText, type Checklist, type ChecklistStep, type StepStatus,
} from '../lib/periods';
import { can } from '../lib/access';
import { checklistPrintHref } from '../lib/checklist-print';
import { journalsHref } from '../lib/journals';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';

/** A period's close checklist: steps 1-9 of the spec, signed off here; closing the period is step 10. */
export function ChecklistPanel({ token, periodId, onChange }: {
  token: string;
  periodId: string;
  onChange?: (checklist: Checklist) => void;
}) {
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [error, setError] = useState('');
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const { access } = useSession();
  const mayEdit = can(access, 'signOffChecklist');
  const { locale, t } = useLocale();

  useEffect(() => {
    let current = true;
    fetchChecklist(token, periodId).then(
      (loaded) => { if (current) { setChecklist(loaded); onChange?.(loaded); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('chk.err.load'))); },
    );
    return () => { current = false; };
    // onChange is a callback from the parent; reloading on its identity is not wanted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, periodId]);

  async function update(step: ChecklistStep, status: StepStatus, note?: string) {
    setBusyStep(step.code);
    setError('');
    try {
      const next = await signOffStep(token, periodId, step.code, status, note);
      setChecklist(next);
      onChange?.(next);
    } catch (e) {
      setError(errorText(e, t, t('chk.err.update')));
    } finally {
      setBusyStep(null);
    }
  }

  if (!checklist) return error ? <p className="error" role="alert">{error}</p> : <p className="empty">{t('chk.loading')}</p>;

  return (
    <div className="checklist">
      <div className="checklist-head">
        <strong>{t('chk.title')}</strong>
        <span className={checklist.complete ? 'status' : 'status warning'}>{checklistProgress(checklist, locale)}</span>
        {checklist.complete && checklist.editable && <span className="muted">{t('chk.ready')}</span>}
        {!checklist.editable && <span className="muted">{t('chk.frozen', { state: stateLabel(checklist.periodState, locale).toLowerCase() })}</span>}
        <Link href={checklistPrintHref(periodId)}>{t('chkprint.print')}</Link>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <ol className="checklist-steps">
        {checklist.steps.map((step) => { const text = stepText(step, locale); return (
          <li key={step.code} className={`step step-${step.status.toLowerCase()}`}>
            <div className="step-main">
              <span className={`step-status step-status-${step.status.toLowerCase()}`}>{stepStatusLabel(step.status, locale)}</span>
              <div>
                <div className="step-title">{step.number}. {text.title}{step.kind === 'AUTOMATIC' && <span className="muted">{t('chk.auto')}</span>}</div>
                <div className="step-description">{text.description}</div>
                {step.subledgers && (
                  <ul className="step-facts">
                    {step.subledgers.map((x) => {
                      const explained = x.agrees && Number(x.difference) !== 0;
                      return (
                        <li key={x.key} className={x.agrees ? 'fact-ok' : 'fact-open'}>
                          {t(`chk.sub.${x.key}`)}{': '}
                          {!x.agrees ? t('chk.sub.off', { amount: formatAmount(x.unexplained) })
                            : explained ? t('chk.sub.explained', { amount: formatAmount(x.difference) }) : t('chk.sub.agrees')}
                          {!x.agrees && <>{' '}<Link href={SUBLEDGER_SCREEN[x.key]}>{t('chk.sub.open')}</Link></>}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {step.fx && (
                  <ul className="step-facts">
                    {step.fx.currencies.length === 0
                      ? <li className="fact-ok">{t('chk.fx.nothing')}</li>
                      : <li>{t('chk.fx.currencies', { currencies: step.fx.currencies.join(', ') })}</li>}
                    {step.fx.run && (
                      <li className={step.fx.pending ? 'fact-open' : 'fact-ok'}>
                        {step.fx.pending ? t('chk.fx.pending', { journal: step.fx.run.journalNumber ?? '' })
                          : step.fx.run.journalNumber === null ? t('chk.fx.empty')
                          : t('chk.fx.posted', { journal: step.fx.run.journalNumber, gain: formatAmount(step.fx.run.totalGain), loss: formatAmount(step.fx.run.totalLoss) })}
                        {' '}<bdi>{step.fx.run.revaluationDate}</bdi>
                      </li>
                    )}
                    {!step.fx.settled && !step.fx.pending && (
                      <li className="fact-open">{t(step.fx.hasPolicy ? 'chk.fx.notRun' : 'chk.fx.noPolicy')}{' '}<Link href="/fx-revaluation">{t('chk.fx.open')}</Link></li>
                    )}
                  </ul>
                )}
                {step.trialBalance && (() => {
                  const tb = step.trialBalance;
                  const { draft, submitted, approved } = tb.pendingJournals;
                  const unposted = draft + submitted + approved;
                  return (
                    <ul className="step-facts">
                      <li className={tb.balanced ? 'fact-ok' : 'fact-open'}>
                        {tb.balanced ? t('chk.tb.balanced', { amount: formatAmount(tb.debits) })
                          : t('chk.tb.unbalanced', { debits: formatAmount(tb.debits), credits: formatAmount(tb.credits) })}
                      </li>
                      {unposted === 0 ? <li className="fact-ok">{t('chk.tb.allPosted')}</li> : (
                        <li className="fact-open">
                          {t('chk.tb.pending', { draft, submitted, approved })}{' '}<Link href="/journals">{t('chk.tb.journals')}</Link>
                        </li>
                      )}
                      {tb.unusualCount === 0 ? <li className="fact-ok">{t('chk.tb.usual')}</li> : (
                        <li className="fact-open">{t('chk.tb.unusual', { count: tb.unusualCount })}</li>
                      )}
                      {tb.unusual.map((a) => (
                        <li key={a.code}>
                          <bdi>{a.code} {locale === 'ar' ? a.nameAr : a.nameEn}</bdi>{': '}
                          {t(a.side === 'CREDIT' ? 'chk.tb.inCredit' : 'chk.tb.inDebit', { amount: formatAmount(a.amount) })}
                        </li>
                      ))}
                      {tb.unusualCount > tb.unusual.length && <li>{t('chk.tb.more', { count: tb.unusualCount - tb.unusual.length })}</li>}
                      {tb.manualWithoutFiles && (tb.manualWithoutFiles.count === 0 ? <li className="fact-ok">{t('chk.tb.backed')}</li> : (
                        <li className="fact-open">
                          {t('chk.tb.unbacked', { count: tb.manualWithoutFiles.count })}{' '}
                          <Link href={journalsHref({ status: 'POSTED', source: 'MANUAL', files: 'without', from: tb.manualWithoutFiles.from, to: tb.manualWithoutFiles.to })}>
                            {t('chk.tb.unbackedList')}
                          </Link>
                        </li>
                      ))}
                      <li><Link href="/reports/trial-balance">{t('chk.tb.open')}</Link></li>
                    </ul>
                  );
                })()}
                {step.statements && (() => {
                  const st = step.statements;
                  return (
                    <ul className="step-facts">
                      <li className={st.balanced ? 'fact-ok' : 'fact-open'}>
                        {st.balanced ? t('chk.st.balanced', { amount: formatAmount(st.assets) })
                          : t('chk.st.unbalanced', { assets: formatAmount(st.assets), other: formatAmount(st.liabilitiesAndEquity) })}
                        {' '}<Link href="/reports/balance-sheet">{t('chk.st.sheet')}</Link>
                      </li>
                      <li>
                        {t(st.netProfit < 0 ? 'chk.st.loss' : 'chk.st.profit', { amount: formatAmount(Math.abs(st.netProfit)) })}
                        {' '}<Link href="/reports/profit-and-loss">{t('chk.st.pl')}</Link>
                      </li>
                      {st.unclassifiedBalanceSheet.length > 0 && (
                        <li className="fact-open">{t('chk.st.unclassifiedBs')} <bdi>{st.unclassifiedBalanceSheet.join(', ')}</bdi></li>
                      )}
                      {st.unclassifiedExpenses.length > 0 && (
                        <li className="fact-open">{t('chk.st.unclassifiedPl')} <bdi>{st.unclassifiedExpenses.join(', ')}</bdi></li>
                      )}
                      {st.unclassifiedBalanceSheet.length + st.unclassifiedExpenses.length > 0 && (
                        <li><Link href="/accounts">{t('chk.st.accounts')}</Link></li>
                      )}
                    </ul>
                  );
                })()}
                {step.inventory && (() => {
                  const inv = step.inventory;
                  return (
                    <ul className="step-facts">
                      {inv.itemsInStock === 0 && Number(inv.stockValue) === 0 ? <li className="fact-ok">{t('chk.inv.none')}</li> : (
                        <li className={inv.posted ? 'fact-ok' : 'fact-open'}>
                          {inv.posted ? t('chk.inv.posted', { count: inv.itemsInStock, amount: formatAmount(inv.stockValue) })
                            : t('chk.inv.off', { amount: formatAmount(inv.unexplained) })}
                        </li>
                      )}
                      {inv.counts > 0 && (
                        <li>{t('chk.inv.counts', { count: inv.counts, differ: inv.countsWithDifference, amount: formatAmount(inv.countValueChange) })}</li>
                      )}
                      {inv.notCountedCount > 0 && (
                        <li className="fact-open">
                          {t('chk.inv.notCounted', { count: inv.notCountedCount })}{' '}<bdi>{inv.notCounted.join(', ')}</bdi>
                          {inv.notCountedCount > inv.notCounted.length && <>{' '}{t('chk.inv.more', { count: inv.notCountedCount - inv.notCounted.length })}</>}
                        </li>
                      )}
                      {inv.slowMovingCount > 0 && (
                        <li className="fact-open">
                          {t('chk.inv.slow', { count: inv.slowMovingCount, days: inv.slowDays, amount: formatAmount(inv.slowMovingValue) })}{' '}<bdi>{inv.slowMoving.join(', ')}</bdi>
                          {inv.slowMovingCount > inv.slowMoving.length && <>{' '}{t('chk.inv.more', { count: inv.slowMovingCount - inv.slowMoving.length })}</>}
                        </li>
                      )}
                      {inv.writeDowns > 0 && <li>{t('chk.inv.writeDowns', { count: inv.writeDowns, amount: formatAmount(inv.writeDownValue) })}</li>}
                      {inv.itemsInStock > 0 && <li><Link href="/inventory">{t('chk.inv.open')}</Link></li>}
                    </ul>
                  );
                })()}
                {step.accruals && (() => {
                  const acc = step.accruals;
                  return (
                    <ul className="step-facts">
                      {acc.receivedNotInvoiced === 0 ? <li>{t('chk.acc.receivedNone')}</li> : (
                        <li>
                          {t('chk.acc.received', { count: acc.receivedNotInvoiced, amount: formatAmount(acc.receivedValue) })}
                          {' '}<Link href="/inventory">{t('chk.acc.grni')}</Link>
                        </li>
                      )}
                      {acc.deliveredNotInvoiced === 0 ? <li className="fact-ok">{t('chk.acc.deliveredNone')}</li> : (
                        <li className="fact-open">
                          {t('chk.acc.delivered', { count: acc.deliveredNotInvoiced, amount: formatAmount(acc.deliveredValue) })}{' '}
                          <bdi>{acc.deliveredOrders.join(', ')}</bdi>
                          {acc.deliveredOrderCount > acc.deliveredOrders.length && <>{' '}{t('chk.inv.more', { count: acc.deliveredOrderCount - acc.deliveredOrders.length })}</>}
                          {' '}<Link href="/ar/orders">{t('chk.acc.orders')}</Link>
                        </li>
                      )}
                      {(acc.amortizationMonthsDue ?? 0) > 0 && (
                        <li className="fact-open">
                          {t('chk.acc.amortizationDue', { count: acc.amortizationMonthsDue ?? 0 })} <bdi>{(acc.amortizationSchedules ?? []).join(', ')}</bdi>
                          {' '}<Link href="/journals/prepayments">{t('chk.acc.schedules')}</Link>
                        </li>
                      )}
                      {(acc.amortizationAwaitingApproval ?? 0) > 0 && (
                        <li className="fact-open">
                          {t('chk.acc.amortizationAwaiting', { count: acc.amortizationAwaitingApproval ?? 0 })}{' '}
                          <Link href="/journals/prepayments">{t('chk.acc.schedules')}</Link>
                        </li>
                      )}
                      {(acc.reversalsWaiting ?? 0) > 0 && (
                        <li className="fact-open">
                          {t('chk.acc.reversalsWaiting', { count: acc.reversalsWaiting ?? 0 })} <bdi>{(acc.reversalJournals ?? []).join(', ')}</bdi>
                          {' '}<Link href="/journals">{t('chk.acc.journals')}</Link>
                        </li>
                      )}
                      {(acc.claimsNotPosted ?? 0) > 0 && (
                        <li className="fact-open">
                          {t('chk.acc.claimsNotPosted', { count: acc.claimsNotPosted ?? 0, value: formatAmount(acc.claimsNotPostedValue ?? '0') })}{' '}
                          <Link href="/ap/expense-claims">{t('chk.acc.claims')}</Link>
                        </li>
                      )}
                      <li className="muted">{t('chk.acc.judge')}</li>
                    </ul>
                  );
                })()}
                {step.tax && (() => {
                  const tax = step.tax;
                  return (
                    <ul className="step-facts">
                      {tax.invoices === 0 ? <li>{t('chk.tax.noInvoices')}</li> : (
                        <li>{t('chk.tax.invoices', { count: tax.invoices, output: formatAmount(tax.outputTax), input: formatAmount(tax.inputTax), net: formatAmount(tax.net) })}</li>
                      )}
                      {tax.accounts.map((a) => (
                        <li key={a.code}>
                          <bdi>{a.code} {locale === 'ar' ? a.nameAr : a.nameEn}</bdi>{': '}
                          {t('chk.tax.account', { movement: formatAmount(a.movement), balance: formatAmount(a.balance) })}
                        </li>
                      ))}
                      {tax.transactions.length === 0 ? <li>{t('chk.tax.noTransactions')}</li> : tax.transactions.map((x) => (
                        <li key={x.direction}>{t('chk.tax.transactions', { direction: t(`chk.tax.dir.${x.direction}`), count: x.count, amount: formatAmount(x.tax) })}</li>
                      ))}
                      <li className="muted">{t('chk.tax.judge')}</li>
                    </ul>
                  );
                })()}
                {step.bankAccounts && (
                  <ul className="step-facts">
                    {step.bankAccounts.length === 0 && <li className="muted">{t('chk.bank.none')}</li>}
                    {step.bankAccounts.map((a) => {
                      return (
                        <li key={a.code} className={a.reconciled ? 'fact-ok' : 'fact-open'}>
                          <bdi>{a.code} {a.name}</bdi>{': '}
                          {!a.statementDate ? t('chk.bank.missing')
                            : a.reconciled ? t('chk.bank.ok') : t('chk.bank.off', { amount: formatAmount(a.difference ?? '0') })}
                          {a.statementDate && <>{' '}<bdi>{a.statementDate}</bdi></>}
                        </li>
                      );
                    })}
                    {step.bankAccounts.some((a) => !a.reconciled) && <li><Link href="/cash/bank">{t('chk.bank.open')}</Link></li>}
                  </ul>
                )}
                {stepNote(step, locale) && <div className="note">{stepNote(step, locale)}</div>}
                {step.completedBy && (
                  <div className="note">
                    {t('chk.by', { status: stepStatusLabel(step.status, locale), who: step.completedBy.email ?? t('chk.aUser') })}
                    {step.completedAt && t('chk.on', { when: new Date(step.completedAt).toLocaleString() })}
                  </div>
                )}
              </div>
            </div>
            {checklist.editable && mayEdit && step.kind === 'MANUAL' && (
              <StepActions step={step} title={text.title} busy={busyStep === step.code} onUpdate={(status, note) => void update(step, status, note)} />
            )}
          </li>
        ); })}
      </ol>
    </div>
  );
}

function StepActions({ step, title, busy, onUpdate }: {
  step: ChecklistStep;
  title: string;
  busy: boolean;
  onUpdate: (status: StepStatus, note?: string) => void;
}) {
  const [note, setNote] = useState('');
  const [needNote, setNeedNote] = useState(false);
  const { t } = useLocale();

  if (step.status !== 'PENDING') {
    return <button className="link-button" type="button" disabled={busy} onClick={() => onUpdate('PENDING')}>{t('chk.undo')}</button>;
  }
  return (
    <div className="step-actions">
      <input aria-label={t('chk.noteFor', { step: title })} placeholder={needNote ? t('chk.whyNA') : t('chk.noteOptional')}
        value={note} maxLength={2000} onChange={(e) => { setNote(e.target.value); setNeedNote(false); }}
        className={needNote ? 'invalid' : undefined} />
      <button className="button" type="button" disabled={busy} onClick={() => onUpdate('DONE', note.trim() || undefined)}>{t('chk.markDone')}</button>
      <button className="button secondary" type="button" disabled={busy}
        onClick={() => (note.trim() ? onUpdate('NOT_APPLICABLE', note.trim()) : setNeedNote(true))}>{t('chk.markNA')}</button>
    </div>
  );
}
