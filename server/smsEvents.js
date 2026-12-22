// The automatic texts (server/smsAuto.js): what each is, its words and when it goes. Staff asked for
// all of these on 2026-12-15 (the SMS list, items 1–14). Each starts off; the master switches it on
// and can change its words and its days on the Text messages settings page, no code changes.
//
// Words: {company} is the name texts are signed with (settings), {first} the person's first name,
// {name} their whole name; the rest are listed with each one. `days`: days before the date it is
// about (0 is the day itself). `hours`: hours before a booked time.

export const EVENTS = [
  // LEASING
  { key: 'signing_link', group: 'Leasing', label: 'Lease ready to sign', when: 'When staff press Send for signing',
    words: ['link', 'unit', 'building'],
    body: '{company}: Hi {first}, your lease for unit {unit}, {building} is ready to sign. Please read and sign it here: {link}' },
  { key: 'lease_signed', group: 'Leasing', label: 'Lease signed', when: 'When the tenant signs online',
    words: ['link', 'unit', 'building'],
    body: '{company}: Thank you {first}, your lease for unit {unit}, {building} is signed. You can download your copy here: {link}' },
  { key: 'renewal', group: 'Leasing', label: 'Lease ending: renewal reminder', when: 'Days before a lease ends, while it is not renewed',
    days: [90, 60, 30], words: ['unit', 'building', 'end_date', 'days'],
    body: '{company}: Hi {first}, your lease for unit {unit}, {building} ends on {end_date}. Please contact the office about renewing.' },

  // APPLICATIONS / PROSPECTS
  { key: 'application_received', group: 'Applications', label: 'Application received', when: 'When an application comes in from the website',
    words: ['reference', 'building'],
    body: '{company}: Hi {first}, we received your rental application {reference} for {building}. We will be in touch soon.' },
  { key: 'application_approved', group: 'Applications', label: 'Application approved', when: 'When staff approve it (or approve with conditions)',
    words: ['reference', 'building'],
    body: '{company}: Good news {first}! Your rental application {reference} for {building} is approved. The office will contact you about the next steps.' },
  { key: 'application_denied', group: 'Applications', label: 'Application denied', when: 'When staff deny it',
    words: ['reference', 'building'],
    body: '{company}: Hi {first}, thank you for applying for {building}. We are not able to approve application {reference}. Please contact the office with any questions.' },
  { key: 'viewing_reminder', group: 'Applications', label: 'Tour reminder', when: 'Hours before a booked tour',
    hours: [24, 2], words: ['when', 'place'],
    body: '{company}: Hi {first}, a reminder that your tour of {place} is on {when}. Reply to this text if you need to change it.' },
  { key: 'viewing_changed', group: 'Applications', label: 'Tour booked or moved', when: 'When staff book or move a tour',
    words: ['when', 'place'],
    body: '{company}: Hi {first}, your tour of {place} is booked for {when}. Reply to this text if you need to change it.' },
  { key: 'viewing_cancelled', group: 'Applications', label: 'Tour cancelled', when: 'When staff take a booked tour off',
    words: ['when', 'place'],
    body: '{company}: Hi {first}, your tour of {place} on {when} is cancelled. Please contact the office to book another time.' },

  // RENT & PAYMENTS
  { key: 'rent_reminder', group: 'Rent and payments', label: 'Rent reminder', when: 'Days before rent is due (0 is the due day). Stops once it is paid',
    days: [5, 1, 0], words: ['amount', 'due_date', 'unit', 'building', 'what'],
    body: '{company}: Hi {first}, a reminder that {what} of {amount} for unit {unit} is due {due_date}. Thank you!' },
  { key: 'rent_late', group: 'Rent and payments', label: 'Late payment notice', when: 'The day a late fee goes on, as the lease says (no late fee: this many days late)',
    days: [5], words: ['amount', 'due_date', 'unit', 'building', 'fee'],
    body: '{company}: Hi {first}, your rent for unit {unit} due {due_date} is late. A late fee of {fee} has been added; {amount} is owed in all. Please pay as soon as you can or call the office.' },
  { key: 'payment_received', group: 'Rent and payments', label: 'Payment received', when: 'When staff record a payment',
    words: ['amount', 'date', 'unit', 'receipt'],
    body: '{company}: Thank you {first}, we received your payment of {amount} on {date} for unit {unit}. Your receipt: {receipt}' },

  // MAINTENANCE
  { key: 'wo_received', group: 'Maintenance', label: 'Work order received', when: 'When a work order is raised for a tenant',
    words: ['ref', 'unit', 'what'],
    body: '{company}: Hi {first}, we received your repair request {ref} ({what}) for unit {unit}. We will let you know when it is scheduled.' },
  { key: 'wo_scheduled', group: 'Maintenance', label: 'Work order scheduled', when: 'When a work order gets its day',
    words: ['ref', 'unit', 'what', 'date'],
    body: '{company}: Hi {first}, your repair {ref} ({what}) for unit {unit} is scheduled for {date}.' },
  { key: 'wo_rescheduled', group: 'Maintenance', label: 'Work order rescheduled', when: 'When its day is moved',
    words: ['ref', 'unit', 'what', 'date'],
    body: '{company}: Hi {first}, your repair {ref} ({what}) for unit {unit} has moved to {date}.' },
  { key: 'wo_accepted', group: 'Maintenance', label: 'Work order accepted', when: 'When the maintenance person takes it',
    words: ['ref', 'unit', 'what', 'who'],
    body: '{company}: Hi {first}, {who} from our maintenance team has your repair request {ref} ({what}) for unit {unit}.' },
  { key: 'wo_on_way', group: 'Maintenance', label: 'Maintenance on the way', when: 'When the maintenance person says they are on the way',
    words: ['ref', 'unit', 'what', 'who', 'minutes'],
    body: '{company}: Hi {first}, {who} from maintenance is on the way to unit {unit} for your repair {ref} ({what}), about {minutes} minutes.' },
  { key: 'wo_completed', group: 'Maintenance', label: 'Work order completed', when: 'When it is marked done',
    words: ['ref', 'unit', 'what'],
    body: '{company}: Hi {first}, your repair {ref} ({what}) for unit {unit} is done. If anything is still wrong, reply to this text.' },
  { key: 'wo_cancelled', group: 'Maintenance', label: 'Work order cancelled', when: 'When it is cancelled',
    words: ['ref', 'unit', 'what'],
    body: '{company}: Hi {first}, your repair {ref} ({what}) for unit {unit} has been cancelled. Please contact the office with any questions.' },

  // MOVE IN / MOVE OUT
  { key: 'move_in', group: 'Move in and move out', label: 'Move-in reminder', when: 'Days before the move-in date',
    days: [1], words: ['unit', 'building', 'date'],
    body: '{company}: Hi {first}, a reminder that your move-in to unit {unit}, {building} is on {date}. Welcome!' },
  { key: 'move_out', group: 'Move in and move out', label: 'Move-out inspection reminder', when: 'Days before the move-out date',
    days: [7, 1], words: ['unit', 'building', 'date'],
    body: '{company}: Hi {first}, a reminder that your move-out inspection for unit {unit}, {building} is on {date}. Please have the unit empty and clean.' },
];

export const EVENT_KEYS = EVENTS.map((e) => e.key);
