import { WRITTEN } from '../src/lib/written.js';

// Words the records are kept in, that a screen shows as they are: the program never writes them itself, so
// collect.js cannot find them. One to a line, as it is kept.
export const RECORDS = [
  ...WRITTEN,
  'month', 'year', 'week', 'night', 'rent', 'deposit', 'fee', 'other',
  'Long stay', 'They moved out', 'It needs cleaning', 'Checked', 'Guest out {0} by 11 AM', 'Guest out {0}', 'by {0}',
  // the kinds of a repair, and of a cleaning
  'AC', 'Appliance', 'Plumbing', 'Electrical', 'Cleaning', 'Pest control', 'Doors and locks', 'Doors and windows', 'Lock', 'Locks', 'Painting', 'Paint', 'Flooring', 'Roof', 'Heating', 'Landscaping', 'General', 'Other',
  // the places a work order can be for, besides a unit, and the steps of making a unit ready
  'Office', 'Laundry room', 'Hallway', 'Hallways', 'Lobby', 'Gym', 'Pool', 'Parking', 'Clubhouse', 'Mail room', 'Outside', 'Make ready', 'Pre-clean', 'Final clean', 'Repair', 'Cleaned',
  // the papers of a lease
  'Move-out', 'none',
  'House rules', 'Signed lease', 'Deposit given back',
  // Said by the phone itself, in the installed app (client/src/lib/whereabouts.js).
  'Your location is on while you work.', 'Your work location is off. Tap here to turn it on again.', 'JNRPro collects your location even when the app is closed or not in use, so your manager can see which property you are at while you work. On the next page, pick the first choice: “Allow all the time”. After a restart of the phone it then also comes back by itself.', 'Open JNRPro and sign in again.', 'New jobs', 'Messages and reminders', 'Lease', 'Receipt', 'Inspection',
];
