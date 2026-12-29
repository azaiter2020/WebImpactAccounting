'use client';

import Link from 'next/link';
import { createContext, useContext, type ReactNode } from 'react';
import { formatAmount } from '../lib/amounts';
import { invoicesHref } from '../lib/ar-ap';
import { statementHref } from '../lib/bank-reconciliation';
import { claimsHref } from '../lib/expense-claims';
import { journalsHref } from '../lib/journals';
import { SUBLEDGER_SCREEN, type ChecklistStep } from '../lib/periods';
import { useLocale } from './LocaleProvider';

/**
 * What the system found for a close checklist step (subledgers, bank accounts, trial balance and so on),
 * shown under the step on the periods screen and on the printed sign-off sheet. On paper (links false)
 * the links to the screens that put things right are left out; the facts stay.
 */
const ShowLinks = createContext(true);

/** A link to the screen that deals with a fact; nothing on paper. */
function Go({ href, children }: { href: string; children: ReactNode }) {
  return useContext(ShowLinks) ? <Link href={href}>{children}</Link> : null;
}

export function StepFacts({ step, links = true }: { step: ChecklistStep; links?: boolean }) {
  const { locale, t } = useLocale();
  return (
    <ShowLinks.Provider value={links}>
      {step.subledgers && (
        <ul className="step-facts">
          {step.subledgers.map((x) => {
            const explained = x.agrees && Number(x.difference) !== 0;
            return (
              <li key={x.key} className={x.agrees ? 'fact-ok' : 'fact-open'}>
                {t(`chk.sub.${x.key}`)}{': '}
                {!x.agrees ? t('chk.sub.off', { amount: formatAmount(x.unexplained) })
                  : explained ? t('chk.sub.explained', { amount: formatAmount(x.difference) }) : t('chk.sub.agrees')}
                {!x.agrees && <>{' '}<Go href={SUBLEDGER_SCREEN[x.key]}>{t('chk.sub.open')}</Go></>}
              </li>
            );
          })}
        </ul>
      )}
      {step.fx && (
        <ul className="step-facts">
          {step.fx.currencies.length === 0
            ? <li className="fact-ok">{t(step.fx.hasPolicy ? 'chk.fx.nothing' : 'chk.fx.nothingUnset')}</li>
            : <li>{t(step.fx.hasPolicy ? 'chk.fx.currencies' : 'chk.fx.currenciesUnset', { currencies: step.fx.currencies.join(', ') })}</li>}
          {step.fx.run && (
            <li className={step.fx.pending ? 'fact-open' : 'fact-ok'}>
              {step.fx.pending ? t('chk.fx.pending', { journal: step.fx.run.journalNumber ?? '' })
                : step.fx.run.journalNumber === null ? t('chk.fx.empty')
                : t('chk.fx.posted', { journal: step.fx.run.journalNumber, gain: formatAmount(step.fx.run.totalGain), loss: formatAmount(step.fx.run.totalLoss) })}
              {' '}<bdi>{step.fx.run.revaluationDate}</bdi>
            </li>
          )}
          {!step.fx.settled && !step.fx.pending && (
            <li className="fact-open">{t(step.fx.hasPolicy ? 'chk.fx.notRun' : 'chk.fx.noPolicy')}{' '}<Go href="/fx-revaluation">{t('chk.fx.open')}</Go></li>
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
                {t('chk.tb.pending', { draft, submitted, approved })}{' '}<Go href="/journals">{t('chk.tb.journals')}</Go>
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
                <Go href={journalsHref({ status: 'POSTED', source: 'MANUAL', files: 'without', from: tb.manualWithoutFiles.from, to: tb.manualWithoutFiles.to })}>
                  {t('chk.tb.unbackedList')}
                </Go>
              </li>
            ))}
            {tb.manualWithoutFiles && tb.supplierInvoicesWithoutFiles && (tb.supplierInvoicesWithoutFiles.count === 0 ? <li className="fact-ok">{t('chk.tb.billsBacked')}</li> : (
              <li className="fact-open">
                {t('chk.tb.billsUnbacked', { count: tb.supplierInvoicesWithoutFiles.count })}{' '}
                <Go href={invoicesHref('ap', { booked: true, files: 'without', from: tb.manualWithoutFiles.from, to: tb.manualWithoutFiles.to })}>
                  {t('chk.tb.unbackedList')}
                </Go>
              </li>
            ))}
            {tb.manualWithoutFiles && tb.claimsWithoutFiles && (tb.claimsWithoutFiles.count === 0 ? <li className="fact-ok">{t('chk.tb.claimsBacked')}</li> : (
              <li className="fact-open">
                {t('chk.tb.claimsUnbacked', { count: tb.claimsWithoutFiles.count })}{' '}
                <Go href={claimsHref({ booked: true, files: 'without', from: tb.manualWithoutFiles.from, to: tb.manualWithoutFiles.to })}>
                  {t('chk.tb.unbackedList')}
                </Go>
              </li>
            ))}
            <li><Go href="/reports/trial-balance">{t('chk.tb.open')}</Go></li>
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
              {' '}<Go href="/reports/balance-sheet">{t('chk.st.sheet')}</Go>
            </li>
            <li>
              {t(st.netProfit < 0 ? 'chk.st.loss' : 'chk.st.profit', { amount: formatAmount(Math.abs(st.netProfit)) })}
              {' '}<Go href="/reports/profit-and-loss">{t('chk.st.pl')}</Go>
            </li>
            {st.unclassifiedBalanceSheet.length > 0 && (
              <li className="fact-open">{t('chk.st.unclassifiedBs')} <bdi>{st.unclassifiedBalanceSheet.join(', ')}</bdi></li>
            )}
            {st.unclassifiedExpenses.length > 0 && (
              <li className="fact-open">{t('chk.st.unclassifiedPl')} <bdi>{st.unclassifiedExpenses.join(', ')}</bdi></li>
            )}
            {st.unclassifiedBalanceSheet.length + st.unclassifiedExpenses.length > 0 && (
              <li><Go href="/accounts">{t('chk.st.accounts')}</Go></li>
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
            {inv.itemsInStock > 0 && <li><Go href="/inventory">{t('chk.inv.open')}</Go></li>}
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
                {' '}<Go href="/inventory">{t('chk.acc.grni')}</Go>
              </li>
            )}
            {acc.deliveredNotInvoiced === 0 ? <li className="fact-ok">{t('chk.acc.deliveredNone')}</li> : (
              <li className="fact-open">
                {t('chk.acc.delivered', { count: acc.deliveredNotInvoiced, amount: formatAmount(acc.deliveredValue) })}{' '}
                <bdi>{acc.deliveredOrders.join(', ')}</bdi>
                {acc.deliveredOrderCount > acc.deliveredOrders.length && <>{' '}{t('chk.inv.more', { count: acc.deliveredOrderCount - acc.deliveredOrders.length })}</>}
                {' '}<Go href="/ar/orders">{t('chk.acc.orders')}</Go>
              </li>
            )}
            {(acc.amortizationMonthsDue ?? 0) > 0 && (
              <li className="fact-open">
                {t('chk.acc.amortizationDue', { count: acc.amortizationMonthsDue ?? 0 })} <bdi>{(acc.amortizationSchedules ?? []).join(', ')}</bdi>
                {' '}<Go href="/journals/prepayments">{t('chk.acc.schedules')}</Go>
              </li>
            )}
            {(acc.amortizationAwaitingApproval ?? 0) > 0 && (
              <li className="fact-open">
                {t('chk.acc.amortizationAwaiting', { count: acc.amortizationAwaitingApproval ?? 0 })}{' '}
                <Go href="/journals/prepayments">{t('chk.acc.schedules')}</Go>
              </li>
            )}
            {(acc.reversalsWaiting ?? 0) > 0 && (
              <li className="fact-open">
                {t('chk.acc.reversalsWaiting', { count: acc.reversalsWaiting ?? 0 })} <bdi>{(acc.reversalJournals ?? []).join(', ')}</bdi>
                {' '}<Go href="/journals">{t('chk.acc.journals')}</Go>
              </li>
            )}
            {(acc.claimsNotPosted ?? 0) > 0 && (
              <li className="fact-open">
                {t('chk.acc.claimsNotPosted', { count: acc.claimsNotPosted ?? 0, value: formatAmount(acc.claimsNotPostedValue ?? '0') })}{' '}
                <Go href="/ap/expense-claims">{t('chk.acc.claims')}</Go>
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
                {a.statementId && a.files === 0 && <>{' · '}{t('chk.bank.noFile')}{' '}<Go href={statementHref(a.accountId, a.statementId)}>{t('chk.bank.attach')}</Go></>}
              </li>
            );
          })}
          {step.bankAccounts.some((a) => !a.reconciled) && <li><Go href="/cash/bank">{t('chk.bank.open')}</Go></li>}
        </ul>
      )}
    </ShowLinks.Provider>
  );
}
