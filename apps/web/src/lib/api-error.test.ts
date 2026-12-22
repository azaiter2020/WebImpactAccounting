import { describe, expect, it } from 'vitest';
import { ApiError, errorText, readApiError } from './api-error';
import { translate, type Translate } from './i18n';

const en: Translate = (key, vars) => translate('en', key, vars);
const ar: Translate = (key, vars) => translate('ar', key, vars);
const reply = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('API errors', () => {
  it('reads the message, the code and the details of a refused request', async () => {
    const e = await readApiError(reply(409, { error: 'A company can have at most 20 webhooks', code: 'webhook_limit', details: { limit: 20, nested: { x: 1 } }, other: 'x' }), 'fallback');
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe('A company can have at most 20 webhooks');
    expect(e.code).toBe('webhook_limit');
    expect(e.details).toEqual({ limit: 20 });
    expect((await readApiError(reply(400, { error: 'Bad', issues: [{ message: 'Name is required' }] }), 'fallback')).message).toBe('Name is required');
    expect((await readApiError(reply(502, 'Bad gateway'), 'Unable to save')).message).toBe('Unable to save');
    // A reply with no words of its own, or no reply at all: the screen's fallback, in the user's language.
    expect(errorText(await readApiError(reply(502, 'Bad gateway'), 'Unable to save'), ar, translate('ar', 'fail.saveTheJournal'))).toBe('تعذّر حفظ القيد');
    expect(errorText(new TypeError('Failed to fetch'), ar, translate('ar', 'fail.loadTheJournals'))).toBe('تعذّر تحميل القيود');
    expect(errorText(new Error('Choose a customer'), ar, 'f')).toBe('Choose a customer');
  });

  it('shows a coded validation issue in the user language, and a schema message as it is', async () => {
    const coded = await readApiError(reply(400, {
      error: 'code: Too small: expected string to have >=3 characters', code: 'validation_too_short', details: { field: 'code', minimum: 3 },
      issues: [{ path: 'code', message: 'Too small: expected string to have >=3 characters', code: 'validation_too_short' }],
    }), 'fallback');
    expect(errorText(coded, en, 'f')).toBe('code: give at least 3 characters');
    expect(errorText(coded, ar, 'f')).toBe('code: أدخل 3 أحرف على الأقل');
    const own = await readApiError(reply(400, { error: 'reason: Say why the step does not apply', issues: [{ path: 'reason', message: 'Say why the step does not apply' }] }), 'fallback');
    expect(errorText(own, ar, 'f')).toBe('Say why the step does not apply');
    // A schema's own message the API has coded: in the user's language too.
    const step = await readApiError(reply(400, {
      error: 'note: Say why the step does not apply', code: 'validation_step_note', details: { field: 'note' },
      issues: [{ path: 'note', message: 'Say why the step does not apply', code: 'validation_step_note' }],
    }), 'fallback');
    expect(errorText(step, ar, 'f')).toBe('اذكر سبب عدم انطباق هذه الخطوة');
    const day = await readApiError(reply(400, {
      error: 'invoiceDate: Invalid date format', code: 'validation_date', details: { field: 'invoiceDate' },
      issues: [{ path: 'invoiceDate', message: 'Invalid date format', code: 'validation_date' }],
    }), 'fallback');
    expect(errorText(day, en, 'f')).toBe('invoiceDate: give a date as YYYY-MM-DD');
  });

  it('names each permission of a duty separation refusal by what it allows', () => {
    const e = new ApiError('Segregation of duties rule "Pay": one person cannot hold all of ap.invoice.create, ap.payment.release',
      'sod_rule_user', { rule: 'Pay', permissions: 'ap.invoice.create, ap.payment.release, ap.new.thing' });
    expect(errorText(e, en, 'x')).toBe('Duty separation rule Pay: one person cannot hold all of these: Create supplier invoices, Release payments, ap.new.thing');
    expect(errorText(e, ar, 'x')).toBe('قاعدة فصل المهام Pay: لا يجوز لشخص واحد أن يملك كل هذه الصلاحيات: إنشاء فواتير الموردين، صرف الدفعات، ap.new.thing');
  });

  it('shows a known code in the user language, with its details', () => {
    const e = new ApiError('A company can have at most 20 webhooks', 'webhook_limit', { limit: 20 });
    expect(errorText(e, en, 'fallback')).toBe('A company can have at most 20 webhooks');
    expect(errorText(e, ar, 'fallback')).toContain('20');
    expect(errorText(e, ar, 'fallback')).not.toContain('company');
  });

  it('labels a state, a journal status or a record named in the details', () => {
    expect(errorText(new ApiError('x', 'line_dimension_inactive', { line: '2', record: 'cost_center', name: 'Retail' }), ar, 'f'))
      .toBe('سطر القيد 2: مركز التكلفة «Retail» غير نشط');
    expect(errorText(new ApiError('x', 'journal_transition', { fromStatus: 'POSTED', toStatus: 'DRAFT' }), en, 'f'))
      .toBe(`A journal cannot go from ${translate('en', 'jstatus.POSTED')} to ${translate('en', 'jstatus.DRAFT')}`);
    expect(errorText(new ApiError('x', 'period_dates_not_open', { from: '2026-11-01', to: '2026-11-30', state: 'CLOSED' }), ar, 'f'))
      .toBe(translate('ar', 'err.period_dates_not_open', { from: '2026-11-01', to: '2026-11-30', state: translate('ar', 'state.CLOSED') }));
    expect(errorText(new ApiError('x', 'category_account_type', { role: 'accumulated_depreciation', account: '6100', needed: 'asset' }), en, 'f'))
      .toBe('The accumulated depreciation account 6100 must be an asset account');
    expect(errorText(new ApiError('x', 'category_account_type', { role: 'accumulated_depreciation', account: '6100', needed: 'asset' }), ar, 'f'))
      .toBe('يجب أن يكون حساب مجمع الإهلاك 6100 من حسابات الأصول');
    expect(errorText(new ApiError('x', 'module_needs_module', { module: 'manufacturing', requiredModule: 'inventory' }), ar, 'f'))
      .toBe(translate('ar', 'err.module_needs_module', { module: 'التصنيع', requiredModule: 'المخزون' }));
    expect(errorText(new ApiError('x', 'module_switched_off', { module: 'payroll' }), en, 'f'))
      .toBe('The Payroll module is switched off for this company. A platform operator can switch it back on.');
  });

  it('falls back to the API words for an unknown code, and to the fallback when there are none', () => {
    expect(errorText(new ApiError('Something new', 'not_in_catalogue'), ar, 'fallback')).toBe('Something new');
    expect(errorText(new ApiError('Plain'), ar, 'fallback')).toBe('Plain');
    expect(errorText(new Error(''), ar, 'fallback')).toBe('fallback');
    expect(errorText('thrown text', ar, 'fallback')).toBe('fallback');
  });
});
