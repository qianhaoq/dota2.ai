import type { KeyboardEvent } from 'react';

/** Automatic activation for a row of tabs or radio buttons with one tab stop. */
export function moveSelection<T>(
  event: KeyboardEvent<HTMLElement>,
  choices: readonly T[],
  select: (choice: T) => void,
) {
  if (event.altKey || event.metaKey || event.ctrlKey || !choices.length) return;
  const { key, currentTarget } = event;
  const radios = currentTarget.getAttribute('role') === 'radiogroup';
  const vertical = radios || currentTarget.getAttribute('aria-orientation') === 'vertical';
  const forward = key === 'ArrowRight' || (vertical && key === 'ArrowDown');
  const backward = key === 'ArrowLeft' || (vertical && key === 'ArrowUp');
  if (!forward && !backward && key !== 'Home' && key !== 'End') return;
  const controls = currentTarget.querySelectorAll<HTMLElement>(radios ? '[role=radio]' : '[role=tab]');
  const index = Array.from(controls).findIndex(control => control === event.target);
  if (index === -1) return;
  event.preventDefault();
  const next = key === 'Home' ? 0 : key === 'End' ? choices.length - 1
    : (index + (forward ? 1 : -1) + choices.length) % choices.length;
  if (index !== next) select(choices[next]);
  controls[next]?.focus();
}
