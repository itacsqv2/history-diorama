/**
 * The person view's lazy chunk (#151, design 3.9): the event panel loads it with `import()` on the
 * first person selection, so the person code stays out of the initial JS and out of the event chunk.
 */
export { PersonDetails } from './PersonDetails';
