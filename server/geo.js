import { country_code as countryCode } from '@roniemartinez/iptocc';

/**
 * Offline IPv4/IPv6 -> ISO 3166-1 alpha-2 country lookup.
 * Uses RIR delegation data bundled with @roniemartinez/iptocc.
 */
export function lookupCountry(ip) {
  if (!ip) return null;
  try {
    const code = countryCode(ip);
    return typeof code === 'string' && /^[A-Z]{2}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}
