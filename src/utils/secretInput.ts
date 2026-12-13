import type { CSSProperties } from 'react';

/** True when the browser can mask a plain text field (Chrome, Edge, Safari, recent Firefox). */
const MASK_VIA_CSS =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-text-security', 'disc');

const MASK_STYLE = { WebkitTextSecurity: 'disc' } as CSSProperties;

/**
 * Props for a masked passkey / pass code / API key field that the browser's
 * password manager leaves alone.
 *
 * Not type="password": browsers treat any password field as a login form and
 * auto-fill the site's saved login password into it (and may offer to save
 * whatever is typed as the login password). A text field masked with
 * -webkit-text-security looks the same but is never touched by the password
 * manager. Browsers without that CSS property fall back to a "new-password"
 * field, which they do not auto-fill with a saved password.
 *
 * Spread first, then pass value/onChange/className as usual. If the field needs
 * its own inline style, merge with `secretInputProps(name).style`.
 */
export function secretInputProps(name: string) {
  return {
    type: MASK_VIA_CSS ? 'text' : 'password',
    name,
    autoComplete: MASK_VIA_CSS ? 'off' : 'new-password',
    autoCorrect: 'off',
    autoCapitalize: 'off',
    spellCheck: false,
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    'data-form-type': 'other',
    style: MASK_VIA_CSS ? MASK_STYLE : undefined,
  } as const;
}
