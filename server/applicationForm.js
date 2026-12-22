// The rental application, as the staff's own form has it ("Rental Application - Own Form 2027 v2",
// Rev. 01/2027). One list, read by the public page that asks (client ApplyPage.jsx), the staff
// screen that shows the answers (Applications.jsx) and the server that checks them
// (server/applications.js), so a question added here is asked, checked and shown.
//
// The Social Security number on the paper form is left out on purpose: the applicant gives it
// to Checkr on Checkr's own page (server/checkr.js), and it never comes through this app.

import { GIVEN } from './placeGiven.js';

const YESNO = [['no', 'No'], ['yes', 'Yes']];
const HOME = [['rent', 'Rent'], ['own', 'Own'], ['other', 'Other']];

// A field: [key, question, kind, more]. Kinds: text, area, email, phone, date, month, money, count,
// choice (one of `options`), ticks (any of `options`), building. `need`: must be answered.
// `when`: [key, value], asked only while that answer is given. `wide`: the full width.
// `adult`: a birth date, of someone 18 or older.
// A section's `list` is a table the applicant adds rows to.
const f = (key, label, kind = 'text', more = {}) => ({ key, label, kind, ...more });
const yesno = (key, label, more = {}) => f(key, label, 'choice', { options: YESNO, need: true, wide: true, ...more });
const need = { need: true };

const home = (p, when) => [
  f(`${p}_street`, 'Street address and unit', 'text', { ...when, need: true, wide: true }),
  f(`${p}_city`, 'City', 'text', { ...when, need: true }), f(`${p}_state`, 'State', 'text', { ...when, need: true }), f(`${p}_zip`, 'ZIP', 'text', { ...when, need: true }),
  f(`${p}_type`, 'Rent or own', 'choice', { ...when, options: HOME, need: true }),
];

// Asked of everyone, each with its own reason: [key, name, the question's end, what else to say].
const RECORD = [
  ['jail', 'County jail', 'in county jail', ' If the case was dropped, say so.'], ['prison', 'Prison', 'in state or federal prison (penitentiary)', ''],
  ['probation', 'Probation', 'on probation', ' Is it finished?'], ['parole', 'Parole', 'on parole', ' Is it finished?'],
];
export const RECORD_KEYS = RECORD.map(([k]) => k);

export const SECTIONS = [
  { key: 'apartment', title: 'The apartment', fields: [
    f('building_id', 'Property', 'building', need), f('floor_plan', 'Apartment # or floor plan'), f('bedrooms', 'Bedrooms', 'count'),
    f('rent_quoted', 'Rent quoted ($ per month)', 'money'), f('move_in_date', 'Desired move-in date', 'date', need), f('lease_months', 'Lease length (months)', 'count'),
    f('adults', 'Adults who will live there', 'count', need), f('children', 'Children who will live there', 'count'),
    f('leasing_agent', 'Leasing agent who helped you'), f('toured_on', 'Date you toured the apartment', 'date'),
    yesno('has_co', 'Is anyone else applying to sign the lease with you?'),
  ], list: { key: 'co_applicants', title: 'Co-applicants', add: 'Add co-applicant', most: 4, when: ['has_co', 'yes'], need: true,
    cols: [f('name', 'Full name', 'text', need), f('email', 'Email', 'email')] } },

  { key: 'about', title: 'About you', fields: [
    f('first_name', 'First name (as on your photo ID)', 'text', need), f('last_name', 'Last name (as on your photo ID)', 'text', need),
    f('middle_name', 'Middle name'), f('other_names', 'Other names you have used'),
    f('birth_date', 'Date of birth', 'date', { need: true, adult: true }), f('id_type', 'Photo ID type and number', 'text', need), f('id_issuer', 'Issuing state or country', 'text', need),
    f('phone', 'Cell phone (optional)', 'phone'), // phone companies refuse a form that makes it a must, as if texts were
    f('other_phone', 'Other phone', 'phone'), f('email', 'Email address (used for lease notices)', 'email', need),
    f('mailing_address', 'Mailing address for refunds and notices, if different from your current home', 'text', { wide: true }),
    yesno('us_citizen', 'U.S. citizen?'),
    f('reach_by', 'Best way to reach you', 'choice', { options: [['call', 'Call'], ['text', 'Text'], ['email', 'Email']] }), f('reach_time', 'Best time to reach you'),
    yesno('smokes', 'Will anyone who lives in the apartment smoke or vape?'),
    yesno('military', 'Is anyone in your household on active military duty, or in the Reserves or National Guard?'),
    yesno('rented_before', 'Have you rented from us or our company before?'), f('rented_where', 'Where and when', 'text', { when: ['rented_before', 'yes'], wide: true }),
    yesno('voucher', 'Will you pay rent with a housing voucher or other rental assistance?'),
    f('voucher_agency', 'Agency and caseworker name', 'text', { when: ['voucher', 'yes'] }), f('voucher_phone', 'Caseworker phone', 'phone', { when: ['voucher', 'yes'] }),
    yesno('needs_guarantor', 'Will you need a guarantor (co-signer)?'),
    f('guarantor_name', 'Guarantor name', 'text', { when: ['needs_guarantor', 'yes'], need: true }), f('guarantor_phone', 'Guarantor phone', 'phone', { when: ['needs_guarantor', 'yes'] }),
  ], note: 'We will send notices under your lease, including electronic notices the lease or the law allows, to your email address until you give us a new one in writing. Smoking and vaping are not allowed inside apartments, on balconies or patios, or within 10 feet of any building. A guarantor must fill out a separate application and sign a guaranty agreement.' },

  { key: 'people', title: 'People who will live with you', intro: 'List everyone else who will live in the apartment, including children. Each person 18 or older must also turn in a separate application.',
    fields: [], list: { key: 'occupants', title: 'People', add: 'Add person', most: 10,
      cols: [f('name', 'Full name', 'text', need), f('relationship', 'Relationship to you', 'text', need), f('birth_date', 'Date of birth', 'date', need), f('photo_id', 'Photo ID number and state (18 or older)')] } },

  { key: 'homes', title: 'Where you have lived', intro: 'Give your current home. If you have lived there less than 5 years, also give the home before it.', fields: [
    ...home('home'),
    f('home_since', 'Lived here since', 'date', need), f('home_rent', 'Monthly rent or mortgage ($)', 'money'), f('home_reason', 'Reason for moving'),
    f('home_landlord', 'Landlord, apartment community or mortgage company'), f('home_contact', 'Contact name'), f('home_contact_phone', 'Contact phone', 'phone'), f('home_contact_email', 'Contact email', 'email'),
    yesno('home_notice', 'Have you given notice to move out?'), f('home_out_date', 'Move-out date', 'date', { when: ['home_notice', 'yes'] }),
    yesno('home_owes', 'Do you owe this landlord any money?'), f('home_owes_amount', 'How much ($)', 'money', { when: ['home_owes', 'yes'] }),
    yesno('has_prev', 'Do you have a previous home to list? (needed if you have lived in your current home less than 5 years)'),
    ...home('prev', { when: ['has_prev', 'yes'] }),
    ...[f('prev_from', 'Lived there from', 'date'), f('prev_to', 'Lived there until', 'date'), f('prev_rent', 'Monthly rent or mortgage ($)', 'money'), f('prev_reason', 'Reason for leaving'),
      f('prev_landlord', 'Landlord, apartment community or mortgage company'), f('prev_contact', 'Contact name'), f('prev_contact_phone', 'Contact phone', 'phone'), f('prev_contact_email', 'Contact email', 'email'),
      f('prev_deposit', 'Did you get your full deposit back?', 'choice', { options: [['yes', 'Yes'], ['no', 'No']] }), f('prev_deposit_why', 'If not, why'),
      f('prev_owes', 'Do you owe this landlord any money?', 'choice', { options: YESNO }), f('prev_owes_amount', 'How much ($)', 'money')].map((x) => ({ ...x, when: ['has_prev', 'yes'] })),
  ] },

  { key: 'work', title: 'Work and income', fields: [
    f('work_status', 'Your work status', 'choice', { need: true, wide: true, options: [['full', 'Full-time'], ['part', 'Part-time'], ['self', 'Self-employed'], ['retired', 'Retired'], ['student', 'Student'], ['none', 'Not working now']] }),
    yesno('has_job', 'Do you have a current employer or business to list?'),
    ...[f('job_employer', 'Employer or business name', 'text', need), f('job_title', 'Position or job title'), f('job_since', 'Start date', 'date'), f('job_income', 'Gross monthly income ($)', 'money', need), f('job_paid', 'How often paid'),
      f('job_address', 'Employer street address'), f('job_city', 'City, state and ZIP'), f('job_phone', 'Work phone', 'phone'), f('job_contact', 'Supervisor or human resources contact'),
      f('job_contact_phone', 'Contact phone', 'phone'), f('job_contact_email', 'Contact email', 'email'), f('job_hours', 'Hours per week', 'count')].map((x) => ({ ...x, when: ['has_job', 'yes'] })),
    yesno('has_old_job', 'Do you have a previous employer to list? (needed if your current job began less than 5 years ago)'),
    ...[f('old_job_employer', 'Employer name', 'text', need), f('old_job_title', 'Position or job title'), f('old_job_from', 'From', 'date'), f('old_job_to', 'To', 'date'), f('old_job_income', 'Gross monthly income ($)', 'money'),
      f('old_job_address', 'Employer address, city, state and ZIP'), f('old_job_phone', 'Work phone', 'phone'), f('old_job_supervisor', 'Supervisor')].map((x) => ({ ...x, when: ['has_old_job', 'yes'] })),
    f('bank', 'Bank or credit union you use (name only, no account numbers)'),
    f('bank_accounts', 'Accounts', 'ticks', { options: [['checking', 'Checking'], ['savings', 'Savings'], ['none', 'None']] }),
  ], list: { key: 'other_income', title: 'Other income', add: 'Add income', most: 6, intro: 'Only income you can document will be counted. You do not have to list child support or alimony unless you want it considered.',
    cols: [f('type', 'Type (benefits, pension, support, other)', 'text', need), f('source', 'Paid by'), f('amount', 'Gross monthly amount ($)', 'money', need)] } },

  { key: 'history', title: 'Credit, rental and criminal history', intro: 'Check each item that is true for you or anyone who will live in the apartment. Any item you leave unchecked means your answer is "No." Then answer the questions under the list.', fields: [
    f('history', 'Check each one that is true', 'ticks', { wide: true, stack: true, options: [
      ['evicted', 'Has been evicted, or was told by a landlord to move out'], ['eviction_open', 'Has an eviction case filed against them right now'],
      ['left_early', 'Moved out before a lease ended without the landlord agreeing'], ['late_rent', 'Paid rent late more than twice in the last 12 months'],
      ['owes_landlord', 'Owes money to a current or past landlord'], ['owes_utility', 'Owes money to an electric, gas or water company'],
      ['bankruptcy', 'Has filed for bankruptcy'], ['sued', 'Has been sued by a landlord for unpaid rent or for property damage'],
      ['conviction', 'Has a conviction, or was placed on probation, for a felony, a sex offense, or a crime against a person or property'], ['registry', 'Is required to register as a sex offender in any state']] }),
    f('history_detail', 'For each item you checked, give the year, place and what happened. We may ask you for more information before we decide.', 'area', { wide: true }),
    ...RECORD.flatMap(([k, name, end, more]) => [yesno(k, `Have you, or anyone who will live with you, ever been ${end}?`),
      f(`${k}_why`, `${name}: who, why, where and when?${more}`, 'area', { when: [k, 'yes'], need: true, wide: true })]),
    f('credit_note', 'Anything about your credit history you want us to know', 'area', { wide: true }),
  ], note: 'A yes does not decide your application by itself: a person reads every answer. Leave out anything a court has expunged or sealed.' },

  { key: 'vehicles', title: 'Vehicles', intro: 'List every vehicle you or anyone in your household owns or drives, including motorcycles and trailers. All vehicles must follow our parking rules.', fields: [
    yesno('wants_parking', 'Want a reserved parking space (if available)?'), yesno('big_vehicle', 'Will you keep a boat, RV, trailer or work vehicle here?'),
  ], list: { key: 'vehicles', title: 'Vehicles', add: 'Add vehicle', most: 6,
    cols: [f('year', 'Year'), f('make', 'Make', 'text', need), f('model', 'Model'), f('color', 'Color'), f('plate', 'License plate'), f('state', 'State')] } },

  { key: 'animals', title: 'Animals', intro: 'No animal may live in or visit the apartment unless we approve it in writing and you sign our Animal Addendum, which may require an animal deposit, a fee and monthly animal rent. A request to keep an assistance animal because of a disability is handled separately under fair housing law.',
    fields: [], list: { key: 'animals', title: 'Animals', add: 'Add animal', most: 4,
      cols: [f('type', 'Kind of animal', 'text', need), f('breed', 'Breed'), f('color', 'Color'), f('weight', 'Weight'), f('age', 'Age'),
        f('fixed', 'Spayed or neutered?', 'choice', { options: YESNO }), f('shots', 'Shots current?', 'choice', { options: YESNO }), f('bitten', 'Ever bitten anyone?', 'choice', { options: YESNO })] } },

  { key: 'insurance', title: 'Insurance and use of the apartment', fields: [
    yesno('insured', "Do you have renter's insurance now?"), f('insurer', 'Insurance company', 'text', { when: ['insured', 'yes'] }), f('policy_no', 'Policy number (if known)', 'text', { when: ['insured', 'yes'] }),
    yesno('business', 'Will anyone run a business from the apartment?'), f('business_what', 'Describe it', 'text', { when: ['business', 'yes'], need: true, wide: true }),
  ], note: "Your lease will require renter's insurance with liability coverage before you move in. Businesses that bring customers, employees or deliveries to the property are not allowed." },

  { key: 'emergency', title: 'Emergency contacts', intro: 'People 18 or older who will not live with you.', fields: [
    f('emergency_name', 'Name', 'text', need), f('emergency_relationship', 'Relationship', 'text', need), f('emergency_phone', 'Cell phone', 'phone', need), f('emergency_other_phone', 'Other phone', 'phone'),
    f('emergency_address', 'Address, city, state and ZIP', 'text', { wide: true }), f('emergency_email', 'Email', 'email'),
    f('emergency2_name', 'Second contact name (optional)'), f('emergency2_relationship', 'Relationship'), f('emergency2_phone', 'Phone', 'phone'), f('emergency2_email', 'Email', 'email'),
    f('belongings', 'If you die, become seriously ill, go missing or are jailed, and a sworn statement (affidavit) confirms it, we may let the people checked here into the apartment to remove your belongings, including items in your mailbox, storage area and shared spaces', 'ticks',
      { wide: true, stack: true, options: [['first', 'The first emergency contact above'], ['spouse', 'Your spouse'], ['family', 'Your parent or child']] }),
  ], note: 'Leaving every box blank lets us allow any of them. In a medical emergency we may, but need not, call emergency medical services for you, at your cost.' },

  { key: 'found', title: 'How you found us', fields: [
    f('found_by', 'How did you find us?', 'choice', { wide: true, options: [['website', 'Website'], ['social', 'Social media'], ['sign', 'Drove by or saw our sign'], ['referred', 'Referred by a person or locator service'], ['other', 'Other']] }),
    f('found_detail', 'Which one, or who', 'text', { wide: true }), f('special_terms', 'Special terms (if any)', 'area', { wide: true }),
  ] },
];

// The files the form asks for, and how many an application may carry.
export const FILE_KINDS = [['photo_id', 'Photo ID'], ['income', 'Proof of income, last 2 months']];
export const MOST_FILES = 8;
export const FILE_MB = 8;
export const TOTAL_MB = 25; // all files together: the web server in front (nginx) refuses anything over 30 MB
export const FILES_NOTE = 'A photo ID for every adult, and proof of income for the last 2 months, such as pay stubs, an offer letter or benefit letters. If you are self-employed, your last 2 years of tax returns and recent bank statements. Our rental selection criteria may ask for more.';

// What the applicant agrees to when signing, word for word from the paper form.
export const CONSENTS = [
  ['criteria', "Before I applied, I was shown the owner's tenant selection criteria and the reasons an application may be denied.",
    "Signing this acknowledgment indicates that you have had the opportunity to review the landlord's tenant selection criteria. The tenant selection criteria may include factors such as criminal history, credit history, current income, and rental history. If you do not meet the selection criteria, or if you provide inaccurate or incomplete information, your application may be rejected and your application fee will not be refunded."],
  ['screening', 'I authorize screening and verification, and collection of the fees and deposit shown above.',
    'I authorize {owner} and its agents to obtain consumer, credit, rental-history, eviction and criminal-background reports about me from consumer reporting agencies before I move in, while I live there and after I move out, for any purpose related to a lease with the owner. I also authorize them to verify everything in this application by any lawful means, including contacting my current and past landlords, employers and income sources, and obtaining my wage and employment history reported to the Texas Workforce Commission. My permission to obtain work history ends 365 days after the date I sign. I authorize the owner or management company named above to collect the fees and deposit listed in the Fees box.'],
  ['declaration', 'I declare that everything here is true and complete, and I agree to the Application Terms.',
    'By signing, I declare that everything in this application is true and complete, that I have read and agree to the Application Terms, and that I am applying only after looking into every fact that matters to me in deciding to rent.'],
];

// The one box that is optional: agreeing to texts. It starts empty, and the words are kept with the
// application when it is ticked (agreed.texts). client/public/privacy.html and terms.html describe it, and so
// does the campaign the phone companies approve, so change them all together.
export const TEXT_CONSENT = 'I agree to receive text messages from The Gates at Sour Lake (Houston Commercial Investments LLC) about my application, viewing, lease, rent, payments, repairs, move-in and move-out, and building notices. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Agreeing is not a condition of renting.';

// A second optional box, apart from that one as the phone companies ask: texts about open apartments and
// discounts, which is advertising (agreed.offers). It is on the page to ask about an apartment too (server/interest.js).
export const OFFER_CONSENT = 'I agree to receive marketing text messages from The Gates at Sour Lake (Houston Commercial Investments LLC) about open apartments, tours, prices and discounts, at the phone number I gave. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Agreeing is not a condition of renting or buying anything.';

const SIGNED = 'The Gates at Sour Lake (Houston Commercial Investments LLC)';
/** Those words with another property's name and company in them. */
export const wordsFor = (words, place) => (!place || place.slug === GIVEN.slug ? words
  : words.replace(SIGNED, () => (place.company && place.company !== place.name ? `${place.name} (${place.company})` : place.name)));

const ticked = (agreed, what) => { try { return !!(typeof agreed === 'string' ? JSON.parse(agreed) : agreed)?.[what]; } catch { return false; } };
/** Whether an applicant ticked each box. `agreed` is the application's own, as kept (text) or as read. */
export const agreedToTexts = (agreed) => ticked(agreed, 'texts');
export const agreedToOffers = (agreed) => ticked(agreed, 'offers');

/** Whether a field (or a list) is asked, given the answers so far. */
export const asked = (x, a) => !x.when || a[x.when[0]] === x.when[1];

/** An answer as a person reads it. */
export function shown(field, value, buildings = []) {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return '';
  if (field.kind === 'ticks') return value.map((v) => field.options.find(([k]) => k === v)?.[1] || v).join('; ');
  if (field.kind === 'choice') return field.options.find(([k]) => k === value)?.[1] || value;
  if (field.kind === 'building') return buildings.find((b) => String(b.id) === String(value))?.name || '';
  if (field.kind === 'money') return `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
  return String(value);
}

/** The day it was this many years ago, as 2008-12-16: born later than that is younger. */
const yearsAgo = (years, now = new Date()) => `${now.getFullYear() - years}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** What is wrong with one answer, or '' when it is fine. */
export function problem(field, value) {
  const v = Array.isArray(value) ? value : String(value ?? '').trim();
  if (!v.length) return field.need ? `${field.label}: please answer this.` : '';
  const bad = `${field.label}: please check this.`;
  if (field.kind === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : bad;
  if (field.kind === 'phone') return v.replace(/\D/g, '').length >= 10 ? '' : bad;
  if (field.kind === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) return bad;
    return field.adult && v > yearsAgo(18) ? `${field.label}: you must be 18 or older to apply.` : '';
  }
  if (field.kind === 'money') return /^\d{1,7}(\.\d{1,2})?$/.test(v) ? '' : `${field.label}: numbers only.`;
  if (field.kind === 'count') return /^\d{1,4}$/.test(v) ? '' : `${field.label}: a whole number.`;
  if (field.kind === 'choice') return field.options.some(([k]) => k === v) ? '' : bad;
  if (field.kind === 'ticks') return Array.isArray(v) && v.every((x) => field.options.some(([k]) => k === x)) ? '' : bad;
  return '';
}

const LENGTH = { area: 2000 };
const keep = (field, value) => (field.kind === 'ticks' ? (Array.isArray(value) ? value.map(String).slice(0, 20) : []) : String(value ?? '').trim().slice(0, LENGTH[field.kind] || 300));

/** One section's answers: only what it asks, trimmed, with everything wrong in `errors`. */
export function readSection(section, raw) {
  const answers = {};
  const errors = [];
  for (const field of section.fields) {
    if (!asked(field, raw)) continue;
    const v = keep(field, raw[field.key]);
    const wrong = problem(field, v);
    if (wrong) errors.push(wrong);
    if (v.length) answers[field.key] = v;
  }
  const { list } = section;
  if (list && asked(list, raw)) {
    const rows = (Array.isArray(raw[list.key]) ? raw[list.key] : []).slice(0, list.most)
      .map((r) => Object.fromEntries(list.cols.map((c) => [c.key, keep(c, r?.[c.key])]))).filter((r) => Object.values(r).some((v) => v.length));
    rows.forEach((r, i) => list.cols.forEach((c) => { const wrong = problem(c, r[c.key]); if (wrong) errors.push(`${list.title} ${i + 1}: ${wrong}`); }));
    if (list.need && !rows.length) errors.push(`${list.title}: please add at least one.`);
    if (rows.length) answers[list.key] = rows;
  }
  return { answers, errors };
}

// The Application Terms, word for word.
export const TERMS = [
  ["T1", "Our lease", "If you are approved, you will sign our current Residential Lease Agreement together with its addenda and our Rules and Regulations. Any special terms must be written into the lease to be binding."],
  ["T2", "Fees and deposit", "The application fee is non-refundable. It pays for the cost of screening and does not guarantee approval. The application deposit does not count as a security deposit. Once the lease is signed by everyone, each applicant's application deposit is applied to the security deposit. Otherwise it is refunded under T7 or kept under T4 or T5."],
  ["T3", "Complete application", "We start processing only after we have: (a) this application, filled out and signed, from you and from every co-applicant and adult occupant; (b) any documents our rental selection criteria require, such as photo ID and proof of income; and (c) every application fee and the application deposit. We do not hold an apartment off the market until your application is complete. Turning in an application does not obligate us to approve you or sign a lease."],
  ["T4", "Signing after approval", "Unless we agree in writing to more time, the lease must be signed by you and every co-applicant no later than 3 days after we tell you of approval in person, by phone or by email, or 5 days after we mail the approval. If anyone misses this deadline, we treat your application as withdrawn; we may retain the application deposit as agreed damages, and our obligations under this application end."],
  ["T5", "Withdrawing", "If you or a co-applicant pulls out before we decide, or says the apartment is no longer wanted, we may retain all application deposits as agreed damages, and neither side owes the other anything further under this application."],
  ["T6", "Our decision", "If we have not told you that you are approved within 7 days after your application, and every co-applicant's application, is complete, you are considered denied. We may tell you in person, by phone, by email or by mail, and telling any one co-applicant counts as telling all of you. Do not assume you are approved until we tell you. The 7-day period can be changed only by a separate written agreement."],
  ["T7", "Refunds", "When an applicant is denied, or considered denied under T6, all application deposits will be returned no later than 30 days afterward. If you ask, we will mail the refund to the address you give us; otherwise we may issue one check payable to all co-applicants and mail it to any one of them. If we deny you without having made our selection criteria available to you, we will also refund your application fee."],
  ["T8", "Weekend and holiday deadlines", "If the deadline for our decision or for a refund falls on a Saturday, Sunday or state or federal holiday, it is extended through the following business day."],
  ["T9", "Keys", "Keys and access devices are issued only after everyone has signed the lease and all other move-in documents, and all rent and deposits due at move-in have been paid."],
  ["T10", "Notices", "A notice we give any applicant is notice to all co-applicants, and a notice from any applicant is notice from all of you."],
  ["T11", "Accurate information", "Answer every question truthfully and completely. If you leave a question blank, give false or incomplete information, or fall short of our rental selection criteria, we may deny your application and keep the application fee. False information discovered after you move in is a default under the lease, and we may end your right to stay. Giving false information to obtain housing may also be a crime."],
  ["T12", "Returned payments", "If any payment you make with this application is returned or rejected for a reason that is not our or our bank's fault, you will owe the returned-payment charge in the Fees box for each one, and we may use any other remedy the law allows."],
  ["T13", "Reporting", "We may report information about your rental history, both good and bad, to credit bureaus, tenant-screening companies and other landlords at any time, as the law allows."],
  ["T14", "Photos and availability", "Photos and floor plans on our website or in ads may show a model or sample apartment, not the one you will rent. Call or visit our office for current availability, features and pricing."],
  ["T15", "Your right to review", "Before you apply or pay anything, you may review this application, our lease and addenda, our Rules and Regulations and our rental selection criteria, and you may have an attorney review them. They are binding legal documents once signed. Changes to the lease must be in writing and signed by all parties. Once everyone has signed the lease, you are entitled to a copy."],
  ["T16", "Legal costs", "In any lawsuit about this application or the lease, the winning party may recover reasonable attorney's fees and costs from the other party."],
  ["T17", "Texas foreign ownership law", "You represent that Texas Property Code §§ 5.251-5.259 (Senate Bill 17, 2025) do not bar you from renting real property in Texas. That law restricts certain individuals and companies connected with designated countries, currently China, Iran, North Korea and Russia, from acquiring leases of one year or longer."],
  ["T18", "Fair housing", "We do not discriminate on the basis of race, color, religion, sex, national origin, familial status or disability, or on any other basis protected by law. If you have a disability, you may ask for a reasonable accommodation or modification at any point in the application process."],
  ["T19", "Privacy and signatures", "We use your personal information only to process this application and manage your tenancy, as our privacy policy describes; a copy is available on request. Electronic, faxed and scanned signatures are binding."],
];
