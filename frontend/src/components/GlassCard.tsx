import type { HTMLAttributes, MouseEvent, ReactNode } from 'react';
import { cn } from '../utils';

interface GlassCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  specular?: boolean;
}

/**
 * VisionOS-inspired optical Liquid Glass surface with zero-rerender
 * cursor-tracking specular border spotlight on desktop pointers.
 */
export function GlassCard({
  children,
  className,
  specular = true,
  onMouseMove,
  onMouseLeave,
  ...rest
}: GlassCardProps) {
  function handleMove(e: MouseEvent<HTMLDivElement>) {
    if (specular) {
      const rect = e.currentTarget.getBoundingClientRect();
      e.currentTarget.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      e.currentTarget.style.setProperty('--my', `${e.clientY - rect.top}px`);
      e.currentTarget.style.setProperty('--spec-op', '1');
    }
    onMouseMove?.(e);
  }

  function handleLeave(e: MouseEvent<HTMLDivElement>) {
    if (specular) {
      e.currentTarget.style.setProperty('--spec-op', '0');
    }
    onMouseLeave?.(e);
  }

  return (
    <div
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      className={cn('glass', specular && 'glass-specular', className)}
      {...rest}
    >
      {children}
    </div>
  );
}
