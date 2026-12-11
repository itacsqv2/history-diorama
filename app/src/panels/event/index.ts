/**
 * The event panel's lazy chunk (#57, design 3.9): the shell loads it with `import()` on the first event
 * or place selection, so the panel and `@diorama/schema` stay out of the initial JS.
 */
export { EventDetails } from './EventDetails';
