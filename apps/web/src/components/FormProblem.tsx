'use client';

import { useEffect, useId } from 'react';
import type { Problem } from '../lib/form-problem';
import { useMessagePlace } from '../lib/open-dialogs';

/**
 * What stops a form from being saved: read out when it appears, and tied to the field it is
 * about (`form` is the prefix of the form's input ids), so a screen reader standing on that
 * field says it is wrong and why. A plain text is about the form as a whole.
 * `hint`: the text is there while the form is still being filled in, so it only describes its
 * field: nothing is read out, and the field is not called wrong.
 */
export function FormProblem({ problem, form, className = 'error full-line', hint = false, as: Tag = 'p' }: {
  problem: Problem | string | null | false | undefined; form: string; className?: string; hint?: boolean; as?: 'p' | 'span';
}) {
  const id = useId();
  const text = problem ? (typeof problem === 'string' ? problem : problem.text) : '';
  const place = useMessagePlace(hint ? '' : text);
  const field = problem && typeof problem !== 'string' && problem.field ? `${form}-${problem.field}` : '';

  useEffect(() => {
    const input = text && field ? globalThis.document.getElementById(field) : null;
    if (!input) return;
    // The field may already point to a hint: that stays, after the problem.
    const others = () => (input.getAttribute('aria-describedby') ?? '').split(' ').filter((x) => x && x !== id);
    input.setAttribute('aria-describedby', [id, ...others()].join(' '));
    if (!hint) input.setAttribute('aria-invalid', 'true');
    return () => {
      const left = others();
      if (left.length > 0) input.setAttribute('aria-describedby', left.join(' ')); else input.removeAttribute('aria-describedby');
      input.removeAttribute('aria-invalid');
    };
  }, [id, text, field, hint]);

  return text ? place(<Tag id={id} className={className} role={hint ? undefined : 'alert'}>{text}</Tag>) : null;
}
