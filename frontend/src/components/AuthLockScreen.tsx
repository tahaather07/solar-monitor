import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion, useAnimationControls } from 'framer-motion';
import { ArrowRight, Check, Eye, EyeOff, Lock } from 'lucide-react';
import { SolarAuraCanvas } from './SolarAuraCanvas';

interface Props {
  visible: boolean;
  initialError?: string;
  onUnlock: (username: string, password: string) => Promise<string | null>;
}

export function AuthLockScreen({ visible, initialError = '', onUnlock }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const [unlockedBurst, setUnlockedBurst] = useState(false);
  const cardControls = useAnimationControls();

  useEffect(() => {
    if (initialError) setError(initialError);
  }, [initialError]);

  useEffect(() => {
    if (visible) {
      setUnlockedBurst(false);
    }
  }, [visible]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const err = await onUnlock(username.trim(), password);
    setBusy(false);
    if (err) {
      setError(err);
      void cardControls.start({
        x: [0, -11, 10, -8, 6, -3, 0],
        transition: { duration: 0.42, ease: [0.36, 0.07, 0.19, 0.97] },
      });
    } else {
      setUnlockedBurst(true);
      setPassword('');
      setShowPassword(false);
    }
  }

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.04, filter: 'blur(10px)' }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-50 flex items-center justify-center p-5 overflow-hidden"
          style={{ backgroundColor: '#050507' }}
        >
          {/* Seamless 60fps Helio-Corona Motion Loop Backdrop */}
          <div className="absolute inset-0">
            <SolarAuraCanvas variant="lock" burst={unlockedBurst} />
          </div>

          {/* Subtle Architectural Precision Hairlines */}
          <div
            className="pointer-events-none fixed inset-x-0 top-0 h-[1px]"
            style={{
              background:
                'linear-gradient(90deg, transparent 8%, rgba(255, 179, 64, 0.32) 50%, transparent 92%)',
            }}
            aria-hidden="true"
          />

          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            animate={
              unlockedBurst
                ? { opacity: 0, y: -12, scale: 1.04 }
                : { opacity: 1, y: 0, scale: 1 }
            }
            exit={{ opacity: 0, y: -10, scale: 1.03 }}
            transition={{ type: 'spring', stiffness: 320, damping: 28 }}
            className="relative z-10 w-full max-w-[404px]"
          >
            {/* Orbiting Prismatic Rim Wrapper */}
            <motion.div
              animate={cardControls}
              className="lock-orbit-card relative rounded-[24px] p-[1px] overflow-hidden"
              style={{
                boxShadow:
                  '0 32px 84px -22px rgba(0, 0, 0, 0.92), 0 0 42px -16px rgba(255, 179, 64, 0.24)',
              }}
            >
              {/* Inner Optical Liquid Glass Surface */}
              <div
                className="relative rounded-[23px] overflow-hidden"
                style={{
                  background:
                    'linear-gradient(148deg, rgba(255,255,255,0.09) 0%, rgba(16,17,24,0.62) 48%, rgba(10,11,16,0.74) 100%)',
                  WebkitBackdropFilter: 'blur(34px) saturate(215%)',
                  backdropFilter: 'blur(34px) saturate(215%)',
                  boxShadow:
                    'inset 0 1px 0 rgba(255, 255, 255, 0.26), inset 0 -1px 0 rgba(255, 255, 255, 0.06)',
                }}
              >
                {/* Top Hardware Header */}
                <div className="px-7 pt-7 pb-6 border-b border-white/[0.09]">
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.06, duration: 0.35 }}
                    className="flex items-center justify-between gap-3 mb-5"
                  >
                    <motion.div
                      whileHover={{ scale: 1.06, rotate: 4 }}
                      transition={{ type: 'spring', stiffness: 380, damping: 20 }}
                      className="w-11 h-11 rounded-[13px] overflow-hidden border border-white/25 bg-[#0a0a0e] shadow-[0_8px_24px_-6px_rgba(255,179,64,0.45)] shrink-0"
                    >
                      <img
                        src="/icon.svg"
                        alt="Solara"
                        width={44}
                        height={44}
                        className="w-full h-full block select-none pointer-events-none"
                      />
                    </motion.div>
                    <span className="mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-white/10 bg-white/[0.04]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#30d158] shadow-[0_0_8px_#30d158] animate-live-dot" />
                      SOLARA OS
                    </span>
                  </motion.div>

                  <motion.h1
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.12, duration: 0.36 }}
                    className="font-display text-[27px] font-bold tracking-tight text-[#f5f6f8] leading-tight"
                  >
                    Solara Telemetry
                  </motion.h1>
                  <motion.p
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.17, duration: 0.36 }}
                    className="text-[13px] text-white/60 mt-1.5 leading-relaxed"
                  >
                    Authenticate to unlock live solar &amp; battery telemetry.
                  </motion.p>
                </div>

                {/* Form Body */}
                <form onSubmit={handleSubmit} className="p-7 flex flex-col gap-4">
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.21, duration: 0.34 }}
                  >
                    <label className="block mono text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50 mb-2">
                      Username
                    </label>
                    <input
                      className="w-full rounded-[12px] border border-white/[0.12] bg-black/45 px-3.5 py-2.5 min-h-[44px] mono text-[13px] text-[#f5f6f8] placeholder:text-white/25 outline-none transition-all focus:border-[#ffb340] focus:bg-black/60 focus:shadow-[0_0_0_3px_rgba(255,179,64,0.16)]"
                      type="text"
                      autoFocus
                      autoCapitalize="none"
                      autoCorrect="off"
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="operator"
                      required
                    />
                  </motion.div>

                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.26, duration: 0.34 }}
                  >
                    <label className="block mono text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50 mb-2">
                      Passkey
                    </label>
                    <div className="relative">
                      <input
                        className="w-full rounded-[12px] border border-white/[0.12] bg-black/45 pl-3.5 pr-11 py-2.5 min-h-[44px] mono text-[13px] text-[#f5f6f8] placeholder:text-white/25 outline-none transition-all focus:border-[#ffb340] focus:bg-black/60 focus:shadow-[0_0_0_3px_rgba(255,179,64,0.16)]"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••••••"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg grid place-items-center text-white/45 hover:text-white/90 transition-colors cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </motion.div>

                  <motion.button
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.31, duration: 0.34 }}
                    whileHover={{ scale: 1.015 }}
                    whileTap={{ scale: 0.975 }}
                    type="submit"
                    disabled={busy || unlockedBurst}
                    className="relative overflow-hidden w-full mt-1 py-2.5 px-4 min-h-[46px] rounded-[12px] bg-[#f5f6f8] hover:bg-white text-[#050507] text-[13.5px] font-semibold tracking-tight inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-65 transition-all shadow-[0_12px_28px_-10px_rgba(255,179,64,0.35)]"
                  >
                    {unlockedBurst ? (
                      <>
                        <Check className="w-4 h-4 text-[#16a34a]" />
                        <span>Unlocked</span>
                      </>
                    ) : (
                      <>
                        <span>{busy ? 'Authenticating…' : 'Unlock Console'}</span>
                        {!busy && <ArrowRight className="w-4 h-4" />}
                      </>
                    )}
                  </motion.button>

                  <div className="min-h-[20px] pt-1 flex items-center justify-center text-center mono text-[11px]">
                    {error || initialError ? (
                      <motion.span
                        key={error || initialError}
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="text-[#ff453a]"
                      >
                        {error || initialError}
                      </motion.span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-white/40 text-[10.5px]">
                        <Lock className="w-3 h-3 text-[#30d158]" />
                        Strictly Read-Only Telemetry Session
                      </span>
                    )}
                  </div>
                </form>
              </div>
            </motion.div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
