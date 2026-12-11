import { AWS_SECURITY_CATALOGUE, AWS_SECURITY_CATALOGUE_VERSION, AWS_SECURITY_CATALOGUE_SHA256 } from './aws-security-catalogue-v2.ts';
import { SECURITY_CATALOGUE, SECURITY_CATALOGUE_VERSION, SECURITY_CATALOGUE_SHA256 } from './security-catalogue.ts';
import { AZURE_SECURITY_CATALOGUE, AZURE_SECURITY_CATALOGUE_VERSION, AZURE_SECURITY_CATALOGUE_SHA256 } from './azure-security-catalogue.ts';
import {AWS_CURRENT_SECURITY_CATALOGUE,AWS_FULL_SECURITY_CATALOGUE_VERSION,AWS_FULL_SECURITY_CATALOGUE_SHA256,AWS_FSBP_COVERAGE} from './aws-security-catalogue-v3.ts';
import {AWS_APPLICABILITY_FIELDS} from './aws-fsbp-fields.ts';
export type ReviewedSecurityControl = (typeof AWS_CURRENT_SECURITY_CATALOGUE)[number] | (typeof AWS_SECURITY_CATALOGUE)[number] | (typeof SECURITY_CATALOGUE)[number] | (typeof AZURE_SECURITY_CATALOGUE)[number];
export const LEGACY_AZURE_CATALOGUE = 'Azure catalogue unsupported';
export function currentSecurityCatalogue(provider: 'AWS' | 'Azure') {
  return provider === 'AWS'
    ? { version: AWS_FULL_SECURITY_CATALOGUE_VERSION, sha256: AWS_FULL_SECURITY_CATALOGUE_SHA256, controls: AWS_CURRENT_SECURITY_CATALOGUE as ReviewedSecurityControl[],coverage:AWS_FSBP_COVERAGE }
    : { version: AZURE_SECURITY_CATALOGUE_VERSION, sha256: AZURE_SECURITY_CATALOGUE_SHA256, controls: AZURE_SECURITY_CATALOGUE as ReviewedSecurityControl[] };
}
export function securityCatalogueFor(provider: 'AWS' | 'Azure', version?: string) {
  if(provider==='AWS'&&version===AWS_SECURITY_CATALOGUE_VERSION)return {version:AWS_SECURITY_CATALOGUE_VERSION,sha256:AWS_SECURITY_CATALOGUE_SHA256,controls:AWS_SECURITY_CATALOGUE as ReviewedSecurityControl[]};
  if (provider === 'AWS' && version === SECURITY_CATALOGUE_VERSION) return {version:SECURITY_CATALOGUE_VERSION,sha256:SECURITY_CATALOGUE_SHA256,controls:SECURITY_CATALOGUE as ReviewedSecurityControl[]};
  if (provider === 'Azure' && version === LEGACY_AZURE_CATALOGUE)
    return { version: LEGACY_AZURE_CATALOGUE, sha256: '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945', controls: [] as ReviewedSecurityControl[] };
  const current = currentSecurityCatalogue(provider);
  if (version && version !== current.version) throw Error('This frozen catalogue version is unavailable. View the saved historical report or explicitly assess the current catalogue.');
  return current;
}
export function controlApplicabilityKeys(provider: 'AWS' | 'Azure', controlId?: string) {
  return provider === 'AWS' ? [...AWS_APPLICABILITY_FIELDS,...(controlId?['applicability.'+controlId]:[])] : AZURE_SECURITY_CATALOGUE.find(c => c.id === controlId)?.applicabilityFields || [];
}
