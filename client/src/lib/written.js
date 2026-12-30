// Sentences the server writes into the records itself, on a work order and in its history (server/workOrders.js,
// makeReady.js, airbnb.js). They are kept in English and shown in the reader's language by written() in say.js, whole or
// not at all: a text with one sentence that is not here was typed by somebody, and stays as they typed it.
// {0} is a name, a date, a place or a number. collect.js reads this list too.
export const WRITTEN = [
  // what is to be done
  'First clean after the move-out: take out what was left behind and clean, so the repairs can be done.',
  'Final clean: the unit has to be ready to move in.', 'The next tenant moves in {0}.',
  'Airbnb cleaning: {0}.', 'Guest out {0} by 11 AM.', 'Guest out {0}.', 'They moved out.', 'It needs cleaning.', 'The next guest arrives the same day.', 'The next guest arrives {0}.',
  // its history
  'Raised for the vacant unit', 'Raised for {0}', 'Assigned to {0}, the property’s cleaner', 'Assigned to {0}, the property’s maintenance', 'Assigned to {0}', 'Assignee removed',
  'Scheduled for {0}', 'Schedule cleared', '{0} → {1}: {2}', '{0} → {1}', 'Reminded {0}', 'Accepted by {0}', '{0} cannot take it: {1}', '{0} cannot take it', 'On the way, about {0} minutes',
  '{0} photo before the work', '{0} photos before the work', '{0} photo after the work', '{0} photos after the work', 'Added {0}', 'Removed {0}',
  'The guest stays longer.', 'The guest’s booking was cancelled.', 'The guest is still in it.',
  'Asked for {0}', 'Ordered: {0}', 'Ready to pick up: {0}', 'Not getting it: {0}', 'No longer needed: {0}',
];
