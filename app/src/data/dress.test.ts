import { afterEach, describe, expect, it, vi } from 'vitest';
import { centreRegionSnapshot, reportCentreRegion, subscribeCentreRegion } from './dress';

/** #280: the region under the map centre, as the map reports it and the clothing section reads it. */
afterEach(() => reportCentreRegion(null));

describe('the centre region store', () => {
  it('starts empty, holds what the map reports and tells listeners only about a change', () => {
    const listener = vi.fn();
    const stop = subscribeCentreRegion(listener);
    expect(centreRegionSnapshot()).toBeNull();
    reportCentreRegion('europe');
    reportCentreRegion('europe');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(centreRegionSnapshot()).toBe('europe');
    reportCentreRegion('east-asia');
    reportCentreRegion(null);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(centreRegionSnapshot()).toBeNull();
    stop();
    reportCentreRegion('oceania');
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
