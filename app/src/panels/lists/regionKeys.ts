import type { Region } from '@diorama/schema';
import type { MessageKey } from '../../i18n/catalogue';

/**
 * The name of each region, as a message key. It has its own file because `app/e2e/bands.spec.ts` reads it outside Vite,
 * where a component's imports do not all load.
 */
export const REGION_KEYS: Record<Region, MessageKey> = {
  europe: 'region.europe',
  'west-asia-north-africa': 'region.west-asia-north-africa',
  'sub-saharan-africa': 'region.sub-saharan-africa',
  'central-asia': 'region.central-asia',
  'south-asia': 'region.south-asia',
  'east-asia': 'region.east-asia',
  'southeast-asia': 'region.southeast-asia',
  'northern-america': 'region.northern-america',
  'latin-america-caribbean': 'region.latin-america-caribbean',
  oceania: 'region.oceania',
};
