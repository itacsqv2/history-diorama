/**
 * The place view's lazy chunk (#58 PR 2, design 3.9): the event panel loads it with `import()` on the
 * first place selection, so the place code stays out of the initial JS and out of the event chunk.
 */
export { PlaceDetails } from './PlaceDetails';
