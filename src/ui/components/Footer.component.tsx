import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { useServices, useSudo } from '@ui-states';
import { shutdown } from '../../shutdown';

type FooterPhase = 'idle' | 'confirming';

const CONFIRM_WINDOW_MS = 2000;

export function Footer() {
  const { services } = useServices();
  const { pending: sudoPending } = useSudo();
  const servicesStopping = services.some((s) => s.status === 'stopping');
  const [phase, setPhase] = useState<FooterPhase>('idle');
  const [confirmAt, setConfirmAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const stopping = servicesStopping;

  useInput(
    (input, key) => {
      if (stopping) return;
      // Ctrl+Q quits immediately. Plain `q` and Escape are aliases for the
      // first-tap-confirm flow so a reflexive press can't kill the session.
      if (key.ctrl && input === 'q') {
        void shutdown(0).catch(() => {});
        return;
      }
      const isConfirmKey = key.escape || input === 'q';
      if (!isConfirmKey) return;
      if (phase === 'confirming') {
        void shutdown(0).catch(() => {});
        return;
      }
      setConfirmAt(Date.now());
      setNow(Date.now());
      setPhase('confirming');
    },
    // Stand down while the password modal owns input — typing 'q' or Esc
    // into a password must not arm/trigger quit.
    { isActive: !sudoPending },
  );

  // Expiry: drop back to idle 2s after the first tap.
  useEffect(() => {
    if (phase !== 'confirming' || confirmAt === null) return;
    const timer = setTimeout(() => {
      setPhase('idle');
      setConfirmAt(null);
    }, CONFIRM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [phase, confirmAt]);

  // Tick once per second while confirming so the countdown re-renders.
  useEffect(() => {
    if (phase !== 'confirming') return;
    const interval = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(interval);
  }, [phase]);

  let remainingSeconds = 0;
  if (phase === 'confirming' && confirmAt !== null) {
    const remainingMs = CONFIRM_WINDOW_MS - (now - confirmAt);
    remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
  }

  const showConfirming = phase === 'confirming' && !stopping;

  return (
    <Box justifyContent="flex-end">
      <Text color={stopping || showConfirming ? colors.text : colors.textDim}>
        {stopping ? (
          <>stopping services…</>
        ) : showConfirming ? (
          <>
            {' '}
            press Escape (or q) <Text underline>again</Text> within{' '}
            {remainingSeconds}s
          </>
        ) : (
          <> press q twice (or Ctrl+Q) to exit</>
        )}
      </Text>
    </Box>
  );
}
