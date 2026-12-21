import { Icon } from '@iconify/react';
import { motion } from 'framer-motion';
import { registerSolarIcons } from './iconData';

registerSolarIcons();

/**
 * Industry-standard transparent vector & animated weather icons:
 * - Animated Meteocons (Bas Milius) for live sun, moon, clouds, and rain
 * - Material Design Icons (Home Assistant Energy / SmartESS standard) for solar panels,
 *   10%-step dynamic batteries, transmission pylons, and home power load.
 * Zero opaque boxes — floats cleanly over both Dark Glass and Light Glass surfaces.
 */

interface SolarSceneProps {
  watts?: number;
  size?: number;
  className?: string;
}

export function SolarSceneIcon({ watts = 0, size = 40, className = '' }: SolarSceneProps) {
  const active = watts > 20;
  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 grid place-items-center select-none ${className}`}
    >
      {active ? (
        <>
          <Icon
            icon="mdi:solar-power-variant"
            width={Math.round(size * 0.88)}
            height={Math.round(size * 0.88)}
            style={{
              color: 'var(--solar)',
              filter: 'drop-shadow(0 0 10px rgba(255,179,64,0.45))',
            }}
          />
          <motion.span
            className="pointer-events-none absolute -top-1 -right-1"
            animate={{ scale: [0.94, 1.06, 0.94] }}
            transition={{ repeat: Infinity, duration: 3, ease: 'easeInOut' }}
          >
            <Icon
              icon="meteocons:clear-day-fill"
              width={Math.round(size * 0.56)}
              height={Math.round(size * 0.56)}
            />
          </motion.span>
        </>
      ) : (
        <>
          <Icon
            icon="mdi:solar-panel"
            width={Math.round(size * 0.82)}
            height={Math.round(size * 0.82)}
            style={{ color: 'var(--txt-2)', opacity: 0.78 }}
          />
          <span className="pointer-events-none absolute -top-1 -right-1">
            <Icon
              icon="meteocons:clear-night-fill"
              width={Math.round(size * 0.52)}
              height={Math.round(size * 0.52)}
            />
          </span>
        </>
      )}
    </div>
  );
}

interface BatteryPackProps {
  soc?: number;
  watts?: number;
  size?: number;
  className?: string;
}

export function BatteryPackIcon({ soc = 0, watts = 0, size = 40, className = '' }: BatteryPackProps) {
  const clamped = Math.max(0, Math.min(100, soc));
  const charging = watts > 25;
  const step = Math.max(10, Math.min(100, Math.round(clamped / 10) * 10));

  let iconName: string;
  if (charging) {
    iconName = `mdi:battery-charging-${step}`;
  } else if (clamped <= 10) {
    iconName = 'mdi:battery-alert';
  } else if (step >= 100) {
    iconName = 'mdi:battery';
  } else {
    iconName = `mdi:battery-${step}`;
  }

  const color = clamped <= 18 ? 'var(--danger)' : clamped <= 35 ? 'var(--solar)' : 'var(--battery)';
  const glow =
    clamped <= 18
      ? 'drop-shadow(0 0 10px rgba(255,69,58,0.45))'
      : clamped <= 35
        ? 'drop-shadow(0 0 10px rgba(255,179,64,0.38))'
        : 'drop-shadow(0 0 10px rgba(48,209,88,0.4))';

  return (
    <motion.div
      style={{ width: size, height: size }}
      animate={charging ? { scale: [1, 1.04, 1] } : undefined}
      transition={charging ? { repeat: Infinity, duration: 2.2, ease: 'easeInOut' } : undefined}
      className={`relative shrink-0 grid place-items-center select-none ${className}`}
    >
      <Icon
        icon={iconName}
        width={Math.round(size * 0.94)}
        height={Math.round(size * 0.94)}
        style={{ color, filter: glow }}
      />
    </motion.div>
  );
}

interface GridTowerProps {
  watts?: number;
  voltage?: number;
  size?: number;
  className?: string;
}

export function GridTowerIcon({ watts = 0, voltage = 230, size = 40, className = '' }: GridTowerProps) {
  const outage = voltage < 80;
  const importing = !outage && watts > 20;

  const iconName = outage
    ? 'mdi:transmission-tower-off'
    : importing
      ? 'mdi:transmission-tower-import'
      : 'mdi:transmission-tower';

  const color = outage ? 'var(--danger)' : importing ? 'var(--grid)' : 'var(--txt-2)';
  const glow = outage
    ? 'drop-shadow(0 0 10px rgba(255,69,58,0.5))'
    : importing
      ? 'drop-shadow(0 0 10px rgba(165,180,252,0.48))'
      : 'none';

  return (
    <motion.div
      style={{ width: size, height: size }}
      animate={outage ? { opacity: [1, 0.55, 1] } : undefined}
      transition={outage ? { repeat: Infinity, duration: 1.3 } : undefined}
      className={`relative shrink-0 grid place-items-center select-none ${className}`}
    >
      <Icon
        icon={iconName}
        width={Math.round(size * 0.9)}
        height={Math.round(size * 0.9)}
        style={{ color, filter: glow, opacity: !outage && !importing ? 0.78 : 1 }}
      />
    </motion.div>
  );
}

interface HomeLoadProps {
  watts?: number;
  size?: number;
  className?: string;
}

export function HomeLoadIcon({ watts = 0, size = 40, className = '' }: HomeLoadProps) {
  const active = watts > 20;
  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 grid place-items-center select-none ${className}`}
    >
      <Icon
        icon={active ? 'mdi:home-lightning-bolt' : 'mdi:home-lightning-bolt-outline'}
        width={Math.round(size * 0.9)}
        height={Math.round(size * 0.9)}
        style={{
          color: 'var(--load)',
          filter: active ? 'drop-shadow(0 0 10px rgba(100,210,255,0.42))' : 'none',
          opacity: active ? 1 : 0.75,
        }}
      />
    </div>
  );
}

interface InverterCoreProps {
  active?: boolean;
  size?: number;
  className?: string;
}

export function InverterCoreIcon({ active = true, size = 36, className = '' }: InverterCoreProps) {
  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 grid place-items-center select-none ${className}`}
    >
      <Icon
        icon="mdi:sine-wave"
        width={Math.round(size * 0.85)}
        height={Math.round(size * 0.85)}
        style={{
          color: active ? 'var(--load)' : 'var(--txt-3)',
          filter: active ? 'drop-shadow(0 0 8px rgba(100,210,255,0.45))' : 'none',
        }}
      />
    </div>
  );
}

interface WeatherArtProps {
  condition?: string;
  cloudPct?: number;
  size?: number;
  className?: string;
}

/**
 * Genuine animated Meteocons (Apple Weather-style transparent animated SVGs).
 */
export function WeatherConditionArt({ condition = '', cloudPct = 20, size = 50, className = '' }: WeatherArtProps) {
  const c = condition.toLowerCase();
  const isRain = c.includes('rain') || c.includes('storm') || c.includes('shower') || c.includes('drizzle');
  const isOvercast = !isRain && (cloudPct >= 70 || c.includes('overcast') || c.includes('heavy'));
  const isPartly = !isRain && !isOvercast && (cloudPct >= 25 || c.includes('partly') || c.includes('cloud'));

  const iconName = isRain
    ? 'meteocons:rain-fill'
    : isOvercast
      ? 'meteocons:overcast-day-fill'
      : isPartly
        ? 'meteocons:partly-cloudy-day-fill'
        : 'meteocons:clear-day-fill';

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 grid place-items-center select-none ${className}`}
    >
      <Icon icon={iconName} width={size} height={size} />
    </div>
  );
}
