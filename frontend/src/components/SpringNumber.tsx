import NumberFlow from '@number-flow/react';
import type { Format } from '@number-flow/react';

interface SpringNumberProps {
  value: number | null | undefined;
  format: (n: number) => string;
  className?: string;
}

/**
 * High-craft rolling odometer number powered by @number-flow/react.
 * Automatically parses numeric value + prefix/suffix from legacy formatters
 * (fmtW, fmtSignedW, fmtKwh, fmtMoney) for smooth 60fps Apple-style digit rolls.
 */
export function SpringNumber({ value, format, className = '' }: SpringNumberProps) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return <span className={`tabular ${className}`}>—</span>;
  }

  const formatted = format(value);
  // Extract optional leading prefix (currency / +/- / minus), numeric core, and trailing unit
  const match = formatted.match(/^([^\d]*)(\d[\d,]*(?:\.\d+)?)(.*)$/);
  if (!match) {
    return <span className={`tabular ${className}`}>{formatted}</span>;
  }

  const [, rawPrefix, numStr, suffix] = match;
  const parsed = parseFloat(numStr.replace(/,/g, ''));
  if (!Number.isFinite(parsed)) {
    return <span className={`tabular ${className}`}>{formatted}</span>;
  }

  const decPart = numStr.split('.')[1];
  const decimals = decPart ? decPart.length : 0;
  const nfFormat: Format = {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: numStr.includes(','),
  };

  return (
    <NumberFlow
      value={parsed}
      prefix={rawPrefix || undefined}
      suffix={suffix || undefined}
      format={nfFormat}
      className={`tabular inline-flex items-baseline ${className}`}
      transformTiming={{ duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
      spinTiming={{ duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
      opacityTiming={{ duration: 280, easing: 'ease-out' }}
    />
  );
}

interface FlowNumberProps {
  value: number | null | undefined;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  className?: string;
}

export function FlowNumber({
  value,
  prefix,
  suffix,
  decimals = 0,
  className = '',
}: FlowNumberProps) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return <span className={`tabular ${className}`}>—</span>;
  }
  return (
    <NumberFlow
      value={value}
      prefix={prefix}
      suffix={suffix}
      format={{
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }}
      className={`tabular inline-flex items-baseline ${className}`}
      transformTiming={{ duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
      spinTiming={{ duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
    />
  );
}
