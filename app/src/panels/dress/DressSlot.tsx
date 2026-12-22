import { memo, useEffect, useState, useSyncExternalStore, type ComponentType } from 'react';
import { centreRegionSnapshot, subscribeCentreRegion } from '../../data/dress';
import type { Region } from '@diorama/schema';

/**
 * The "How people dressed" section's place in the panel (#280). This file is all the initial JS carries: the section
 * itself (`Dress.tsx`, its data loader and its lightbox) is a lazy chunk that loads only once the panel is open and the
 * map has a region under its centre. A chunk that fails to load leaves the slot empty and the panel as it was; the next
 * open tries again.
 */
type View = ComponentType<{ region: Region; year: number }>;

export const DressSlot = memo(function DressSlot({ open, year }: { open: boolean; year: number }) {
  const region = useSyncExternalStore(subscribeCentreRegion, centreRegionSnapshot, centreRegionSnapshot);
  const [View, setView] = useState<View | null>(null);
  const wanted = open && region !== null;
  useEffect(() => {
    if (!wanted || View) return;
    let live = true;
    import('./Dress').then(
      (m) => live && setView(() => m.Dress),
      (error: unknown) => console.warn('DIORAMA: the clothing section could not load; the panel goes on without it.', error),
    );
    return () => {
      live = false;
    };
  }, [wanted, View]);
  return wanted && View && region ? <View region={region} year={year} /> : null;
});
