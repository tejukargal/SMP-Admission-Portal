import type { ResultStatus } from '../../utils/resultStanding';

/** Outcome colour for a standing / session status (chips, pills, tiles). */
export function statusColor(status: ResultStatus): string {
  if (status === 'Distinction') return '#0FA968';
  if (status === 'First Class') return '#0284C7';
  if (status === 'Second Class') return '#7C3AED';
  if (status === 'Pass') return '#0FA968';
  if (status === 'Credits pending') return '#E11D48';
  if (status === 'Withheld' || status === 'Bridge only') return '#D97706';
  return '#8A93A3';
}
