import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';

/** Catches a lazy chunk that failed to load (or threw), so the part that needed it shows `fallback` and the app stays up. */
class ChunkBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    console.error('DIORAMA: a lazy part of the first-fossils feature failed; the rest of the app is not affected.', error);
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * A lazy component with a boundary (#247). A chunk that does not load, or a render that throws, must not blank the app: the
 * boundary shows `fallback(retry)` and Retry makes a new lazy import (React keeps a failed one). Nothing retries by itself, so
 * a dead chunk cannot loop. `load` must be a module-level function.
 */
export function LazyChunk<P extends object>({ load, props, fallback, pending = null }: { load: () => Promise<{ default: ComponentType<P> }>; props: P; fallback: (retry: () => void) => ReactNode; pending?: ReactNode }) {
  // A new lazy import only on Retry (React keeps a failed one), made in the event handler and not in render.
  const [chunk, setChunk] = useState(() => ({ attempt: 0, Chunk: lazy(load) }));
  const { Chunk } = chunk;
  return (
    <ChunkBoundary key={chunk.attempt} fallback={fallback(() => setChunk((c) => ({ attempt: c.attempt + 1, Chunk: lazy(load) })))}>
      <Suspense fallback={pending}>
        <Chunk {...(props as P & React.JSX.IntrinsicAttributes)} />
      </Suspense>
    </ChunkBoundary>
  );
}
