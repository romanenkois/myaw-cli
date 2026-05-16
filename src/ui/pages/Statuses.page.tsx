import { memo, useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import {
  colors,
  STATUS_COLOR,
  STATUS_GLYPH,
  SYSTEM_STATE_COLOR,
  SYSTEM_STATE_GLYPH,
  SYSTEM_STATE_LABEL,
  isActiveStatus,
} from '@styles';
import {
  useSelectedService,
  useServices,
  useSudo,
  useSystemServices,
  useTabs,
  type ServiceSummary,
  type SystemServiceSummary,
} from '@ui-states';
import { SudoAuthError, launchClaudeTerminal } from '@services';
import type { ServiceStatus } from '@services';

function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs == null) return;
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function formatUptime(elapsedMs: number): string {
  const s = Math.floor(elapsedMs / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function uptime(
  startedAt: number | undefined,
  status: ServiceStatus,
  now: number,
): string {
  if (!startedAt || !isActiveStatus(status)) return '—';
  return formatUptime(now - startedAt);
}

const STARTING_GLYPHS = ['◐', '◓', '◑', '◒'] as const;
const STARTING_FRAME_MS = 300;

const URL_COLUMN_OFFSET = 59 + 2;

const ESC = '\x1b';
const BEL = '\x07';

function hyperlink(href: string, label: string): string {
  return `${ESC}]8;;${href}${BEL}${label}${ESC}]8;;${BEL}`;
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return '…';
  return `${text.slice(0, max - 1)}…`;
}

export function Statuses() {
  const { services, start, stop, restart } = useServices();
  const {
    systemServices,
    available: systemAvailable,
    run: runSystem,
  } = useSystemServices();
  const { current, setCurrent } = useTabs();
  const { selectedIndex, setSelectedIndex } = useSelectedService();
  const { ensureSudo } = useSudo();

  const sysRows = systemAvailable ? systemServices : [];
  const totalRows = services.length + sysRows.length;

  // One cursor spanning app rows then system rows. App-range moves are mirrored
  // into the shared selected-service index so Enter→console and the Consoles
  // tab stay aligned; system rows leave it untouched.
  const [cursor, setCursor] = useState(0);
  const clampedCursor = Math.min(Math.max(0, cursor), Math.max(0, totalRows - 1));
  const inAppRange = clampedCursor < services.length;
  const sysIndex = clampedCursor - services.length;

  useEffect(() => {
    if (inAppRange) setSelectedIndex(clampedCursor);
  }, [inAppRange, clampedCursor, setSelectedIndex]);

  // Keep the cursor on the app row the shared state points at when it changes
  // from elsewhere (e.g. Consoles [/]).
  useEffect(() => {
    if (inAppRange && selectedIndex !== clampedCursor) setCursor(selectedIndex);
  }, [selectedIndex, inAppRange, clampedCursor]);

  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const say = (m: string) => {
    if (mounted.current) setMessage(m);
  };

  /**
   * Run a privileged system action, prompting (and re-prompting on a wrong
   * password) up to a few times. The password modal owns the screen while
   * `ensureSudo()` is pending; this promise chain survives the remount.
   */
  async function privileged(
    name: string,
    action: 'start' | 'stop' | 'restart',
  ) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const ok = await ensureSudo();
      if (!ok) return;
      try {
        await runSystem(name, action);
        return;
      } catch (err) {
        if (err instanceof SudoAuthError) continue; // password cleared → retry
        say(`system action failed: ${String(err)}`);
        return;
      }
    }
  }

  function onSystemToggle(svc: SystemServiceSummary) {
    if (svc.busy || svc.state === 'activating' || svc.state === 'deactivating')
      return;
    void privileged(svc.name, svc.state === 'active' ? 'stop' : 'start');
  }

  useInput(
    (input, key) => {
      if (totalRows === 0) return;

      if (key.upArrow) {
        setCursor((c) => Math.max(0, Math.min(c, totalRows - 1) - 1));
        return;
      }
      if (key.downArrow) {
        setCursor((c) => Math.min(totalRows - 1, Math.min(c, totalRows - 1) + 1));
        return;
      }

      if (inAppRange) {
        const svc = services[clampedCursor];
        if (!svc) return;
        if (key.return) {
          setCurrent('consoles');
        } else if (input === 's') {
          if (svc.status === 'stopping') return;
          if (svc.status === 'running' || svc.status === 'starting')
            void stop(svc.name);
          else start(svc.name);
        } else if (input === 'r') {
          if (svc.status === 'stopping') return;
          void restart(svc.name);
        } else if (input === 'c') {
          const res = launchClaudeTerminal(svc.localPath);
          say(
            res.ok
              ? `opened Claude in ${res.emulator} (${svc.localPath})`
              : `couldn't open terminal: ${res.detail}`,
          );
        }
        return;
      }

      // System row.
      const svc = sysRows[sysIndex];
      if (!svc) return;
      if (input === 's') onSystemToggle(svc);
      else if (input === 'r') void privileged(svc.name, 'restart');
      else if (input === 'c') say('no working directory for a system service');
    },
    { isActive: current === 'statuses' },
  );

  if (totalRows === 0) {
    return (
      <Text color={colors.textDim}>
        no services configured — edit src/core/data/services.config.ts
      </Text>
    );
  }

  return (
    <Box flexDirection="column">
      {services.map((svc, i) => (
        <ServiceRow key={svc.name} svc={svc} selected={i === clampedCursor} />
      ))}

      <Box marginTop={1}>
        <Text color={colors.border}>── system services ──</Text>
      </Box>
      {!systemAvailable ? (
        <Text color={colors.textDim}>
          systemctl/sudo unavailable on this host — system services disabled
        </Text>
      ) : sysRows.length === 0 ? (
        <Text color={colors.textDim}>
          none configured — edit src/core/data/system-services.config.ts
        </Text>
      ) : (
        sysRows.map((svc, i) => (
          <SystemServiceRow
            key={svc.unit}
            svc={svc}
            selected={services.length + i === clampedCursor}
          />
        ))
      )}

      <Box marginTop={1} flexDirection="column">
        <Text color={colors.textDim}>
          ↑/↓ select · Enter console · s start/stop · r restart · c Claude here
        </Text>
        {message && <Text color={colors.accent}>{message}</Text>}
      </Box>
    </Box>
  );
}

const ServiceRow = memo(function ServiceRow({
  svc,
  selected,
}: {
  svc: ServiceSummary;
  selected: boolean;
}) {
  const uptimeNow = useNow(isActiveStatus(svc.status) ? 1000 : null);
  const glyphNow = useNow(svc.status === 'starting' ? STARTING_FRAME_MS : null);
  const { columns } = useWindowSize();

  const glyph =
    svc.status === 'starting'
      ? STARTING_GLYPHS[
          Math.floor(glyphNow / STARTING_FRAME_MS) % STARTING_GLYPHS.length
        ]
      : STATUS_GLYPH[svc.status];
  const color = STATUS_COLOR[svc.status];

  const isTerminal =
    svc.status === 'crashed' ||
    svc.status === 'exited' ||
    svc.status === 'stopped';

  let detail = '';
  if (isTerminal) {
    if (svc.exitCode !== undefined) detail = `exit ${svc.exitCode}`;
    else if (svc.exitSignal !== undefined) detail = `signal ${svc.exitSignal}`;
  } else if (svc.status === 'starting' && svc.startedAt) {
    detail = `${Math.floor((glyphNow - svc.startedAt) / 1000)}s`;
  } else if (svc.pid !== undefined) {
    detail = `pid ${svc.pid}`;
  }

  const urlMax = columns - URL_COLUMN_OFFSET;

  return (
    <Box>
      <Box width={2}>
        <Text color={selected ? colors.accent : colors.textDim}>
          {selected ? '›' : ' '}
        </Text>
      </Box>
      <Box width={3}>
        <Text color={color}>{glyph}</Text>
      </Box>
      <Box width={18}>
        <Text color={colors.text} bold={selected}>
          {svc.name}
        </Text>
      </Box>
      <Box width={10}>
        <Text color={color}>{svc.status}</Text>
      </Box>
      <Box width={14}>
        <Text color={colors.textDim}>{detail}</Text>
      </Box>
      <Box width={12}>
        <Text color={colors.textDim}>
          {uptime(svc.startedAt, svc.status, uptimeNow)}
        </Text>
      </Box>
      <Box>
        <Text color={colors.textDim} wrap="truncate">
          {svc.url && urlMax >= 1
            ? hyperlink(svc.url, clip(svc.url, urlMax))
            : ''}
        </Text>
      </Box>
    </Box>
  );
});

const SystemServiceRow = memo(function SystemServiceRow({
  svc,
  selected,
}: {
  svc: SystemServiceSummary;
  selected: boolean;
}) {
  const glyphNow = useNow(
    svc.state === 'activating' || svc.state === 'deactivating'
      ? STARTING_FRAME_MS
      : null,
  );
  const animating =
    svc.state === 'activating' || svc.state === 'deactivating';
  const glyph = animating
    ? STARTING_GLYPHS[
        Math.floor(glyphNow / STARTING_FRAME_MS) % STARTING_GLYPHS.length
      ]
    : SYSTEM_STATE_GLYPH[svc.state];
  const color = SYSTEM_STATE_COLOR[svc.state];

  return (
    <Box>
      <Box width={2}>
        <Text color={selected ? colors.accent : colors.textDim}>
          {selected ? '›' : ' '}
        </Text>
      </Box>
      <Box width={3}>
        <Text color={color}>{glyph}</Text>
      </Box>
      <Box width={18}>
        <Text color={colors.text} bold={selected}>
          {svc.name}
          {svc.required ? <Text color={colors.accent}>*</Text> : ''}
        </Text>
      </Box>
      <Box width={14}>
        <Text color={color}>{SYSTEM_STATE_LABEL[svc.state]}</Text>
      </Box>
      <Box width={12}>
        <Text color={colors.textDim}>{svc.enabled ?? '—'}</Text>
      </Box>
      <Box>
        <Text color={colors.textDim} wrap="truncate">
          {svc.unit}
          {svc.description ? ` · ${svc.description}` : ''}
        </Text>
      </Box>
    </Box>
  );
});
