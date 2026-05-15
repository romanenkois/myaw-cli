// Strips terminal control sequences from arbitrary child output before we
// render it. The threat model is escape-sequence injection from attacker
// controllable data flowing through a service's stdout/stderr (HTTP request
// bodies, log fields, error messages) — terminals can interpret these
// sequences to retitle the window, write the clipboard (OSC 52), inject
// hyperlinks, reset the screen, etc.
//
// Algorithm: a single pass over the string. We strip:
//   - ESC introduced sequences:
//       CSI:  ESC [ ... <final byte 0x40-0x7E>
//       OSC:  ESC ] ... <BEL | ST(ESC \)>
//       DCS:  ESC P ... ST
//       SOS:  ESC X ... ST
//       PM:   ESC ^ ... ST
//       APC:  ESC _ ... ST
//       single-char and intermediate-byte ESC sequences (e.g. ESC c, ESC #8)
//   - C0 controls (0x00-0x1F) except \t and \n
//   - DEL (0x7F)
//   - C1 controls (0x80-0x9F)
//
// Anything we can't classify gets dropped rather than passed through, which
// is the safe default for a viewer that has no need to honor any control
// codes.

const ESC = 0x1b;
const BEL = 0x07;
const BACKSLASH = 0x5c;

function isCsiFinal(code: number): boolean {
  return code >= 0x40 && code <= 0x7e;
}

function isIntermediate(code: number): boolean {
  return code >= 0x20 && code <= 0x2f;
}

function isCsiParam(code: number): boolean {
  return code >= 0x30 && code <= 0x3f;
}

function isC0Stripped(code: number): boolean {
  // Keep \t (0x09) and \n (0x0A). Strip everything else 0x00-0x1F, plus DEL.
  if (code === 0x09 || code === 0x0a) return false;
  return code <= 0x1f || code === 0x7f;
}

function isC1(code: number): boolean {
  return code >= 0x80 && code <= 0x9f;
}

export function sanitizeLogText(input: string): string {
  let out = '';
  const len = input.length;
  let i = 0;

  while (i < len) {
    const code = input.charCodeAt(i);

    if (code === ESC) {
      const next = i + 1 < len ? input.charCodeAt(i + 1) : -1;

      // ESC followed by another ESC: only consume the first ESC and let the
      // outer loop reprocess the second one as a fresh introducer. Previously
      // we ate both bytes, dropping a legitimate introducer and leaking its
      // payload (e.g. `ESC ESC ] 0;evil BEL` rendered `]0;evil` as text).
      if (next === ESC) {
        i += 1;
        continue;
      }

      i += 2;

      if (next === 0x5b /* [ */) {
        // CSI: parameter bytes 0x30-0x3F, intermediate bytes 0x20-0x2F,
        // terminated by a final byte 0x40-0x7E. Anything else (e.g. a
        // printable letter) is not a valid CSI byte — stop consuming and let
        // the outer loop handle that byte as normal text. This keeps a
        // malformed `ESC [hello` from swallowing `hello`.
        while (i < len) {
          const c = input.charCodeAt(i);
          if (isCsiFinal(c)) {
            i++;
            break;
          }
          if (!isCsiParam(c) && !isIntermediate(c)) {
            // Not a valid CSI byte — abandon the sequence without consuming
            // this byte. The outer loop reprocesses it.
            break;
          }
          i++;
        }
        continue;
      }

      if (
        next === 0x5d /* ] */ ||
        next === 0x50 /* P */ ||
        next === 0x58 /* X */ ||
        next === 0x5e /* ^ */ ||
        next === 0x5f /* _ */
      ) {
        // OSC/DCS/SOS/PM/APC: terminated by BEL or ST (ESC \).
        while (i < len) {
          const c = input.charCodeAt(i);
          if (c === BEL) {
            i++;
            break;
          }
          if (
            c === ESC &&
            i + 1 < len &&
            input.charCodeAt(i + 1) === BACKSLASH
          ) {
            i += 2;
            break;
          }
          i++;
        }
        continue;
      }

      // ESC with intermediate bytes (e.g. ESC # 8) — consume intermediates then
      // one final byte.
      if (isIntermediate(next)) {
        while (i < len && isIntermediate(input.charCodeAt(i))) i++;
        if (i < len) i++;
        continue;
      }

      // Lone ESC or single-char escape (e.g. ESC c). Already consumed `next`.
      continue;
    }

    if (isC0Stripped(code) || isC1(code)) {
      i++;
      continue;
    }

    out += input[i];
    i++;
  }

  return out;
}
