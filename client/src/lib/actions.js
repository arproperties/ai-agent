// What the signed-in person may change (server/actions.js): 'add', 'edit', 'delete'. Set
// once from /auth/me and read wherever a button that adds, edits or deletes is offered.
// The server checks every request again; this only keeps what would be refused from
// being offered.
let held = new Set();

export const setActions = (list) => { held = new Set(list || []); };
export const canDo = (key) => held.has(key);

// A maintenance account (server: users.job): it sees only the work orders given to it, and Work orders shows its own steps.
let crew = false;
export const setCrew = (on) => { crew = !!on; };
export const isCrew = () => crew;
