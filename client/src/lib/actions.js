// What the signed-in person may change (server/actions.js): 'add', 'edit', 'delete'. Set
// once from /auth/me and read wherever a button that adds, edits or deletes is offered.
// The server checks every request again; this only keeps what would be refused from
// being offered.
let held = new Set();

export const setActions = (list) => { held = new Set(list || []); };
export const canDo = (key) => held.has(key);

// A maintenance or a cleaner's account (server: users.job): it sees only the work orders given to it, and Work orders shows its own steps.
let job = null;
export const CREW = ['maintenance', 'cleaner'];
export const setCrew = (its) => { job = CREW.includes(its) ? its : null; };
export const isCrew = () => !!job;
export const isCleaner = () => job === 'cleaner';
