export type AccountAccess = 'active' | 'disabled' | 'revoked';

export function accessLabel(status?: AccountAccess | null) {
  if (status === 'disabled') return 'Disabled';
  if (status === 'revoked') return 'Access revoked';
  return '';
}

export function withAccess(name: string, status?: AccountAccess | null) {
  const label = accessLabel(status);
  return label ? `${name} (${label})` : name;
}
