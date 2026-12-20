import { useEffect, useRef } from 'react';

/**
 * Six separate boxes, one digit each. Typing advances to the next box, Backspace
 * moves back, and pasting six digits fills every box. The parent keeps a single
 * string value so validation and API calls stay simple.
 */
export function PinInput({
  value,
  onChange,
  id = 'pin',
  label,
  disabled = false,
  autoFocus = false,
}: {
  value: string;
  onChange: (next: string) => void;
  id?: string;
  label: string;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, index) => value[index] ?? '');

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);

  function setDigit(index: number, raw: string) {
    const digit = raw.replace(/\D/g, '').slice(-1);
    const next = digits.map((current, i) => (i === index ? digit : current)).join('');
    onChange(next.slice(0, 6));
    if (digit && index < 5) refs.current[index + 1]?.focus();
  }

  function onKeyDown(index: number, event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Backspace' && !digits[index] && index > 0) {
      refs.current[index - 1]?.focus();
    }
    if (event.key === 'ArrowLeft' && index > 0) refs.current[index - 1]?.focus();
    if (event.key === 'ArrowRight' && index < 5) refs.current[index + 1]?.focus();
  }

  function onPaste(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (pasted.length === 0) return;
    event.preventDefault();
    onChange(pasted);
    refs.current[Math.min(pasted.length, 5)]?.focus();
  }

  return (
    <div>
      <label htmlFor={`${id}-0`} className="block text-sm font-medium">
        {label}
      </label>
      <div className="mt-1 flex justify-center gap-2" role="group" aria-label={label}>
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(node) => {
              refs.current[index] = node;
            }}
            id={`${id}-${index}`}
            type="password"
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            pattern="[0-9]*"
            maxLength={1}
            disabled={disabled}
            value={digit}
            aria-label={`Digit ${index + 1} daripada 6`}
            onChange={(event) => setDigit(index, event.target.value)}
            onKeyDown={(event) => onKeyDown(index, event)}
            onPaste={onPaste}
            className="tabular h-12 w-11 rounded-control border border-border-strong bg-surface text-center text-xl font-bold focus:border-accent disabled:opacity-50"
          />
        ))}
      </div>
    </div>
  );
}
