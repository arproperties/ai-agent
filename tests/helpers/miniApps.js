// A material request app, as Reem would write it: the shared fixture for the mini app tests.
export const materialRequest = () => ({
  name: 'Material request',
  about: 'Site material requests for the JVC school: the storekeeper asks, the admin approves, the accountant pays.',
  roles: ['Storekeeper', 'Admin', 'Accountant'],
  tables: [{
    name: 'Requests',
    fields: [
      { name: 'Item', type: 'text', required: true },
      { name: 'Quantity', type: 'number' },
      { name: 'Amount', type: 'money' },
      { name: 'Delivery date', type: 'date' },
      { name: 'Supplier email', type: 'email' },
    ],
    steps: [
      { name: 'Asked', role: 'Storekeeper' },
      { name: 'Approved', role: 'Admin' },
      { name: 'Paid', role: 'Accountant' },
      { name: 'Received', role: 'Storekeeper' },
    ],
  }],
  numbers: [
    { name: 'Requests', table: 'requests', op: 'count' },
    { name: 'Waiting approval', table: 'requests', op: 'count', where: { step: 'asked' } },
    { name: 'Total spent', table: 'requests', op: 'sum', field: 'amount', unit: 'AED' },
  ],
  widgets: [
    { type: 'tile', number: 'requests' },
    { type: 'tile', number: 'waiting_approval', color: 'orange' },
    { type: 'tile', number: 'total_spent' },
    { type: 'bar', table: 'requests', group: 'step', title: 'Where the requests are' },
    { type: 'list', table: 'requests', title: 'Latest requests', limit: 5 },
  ],
  automations: [
    { name: 'Tell the admin', when: { kind: 'step', table: 'requests', step: 'asked' }, do: [{ kind: 'buzz', to: 'Admin', text: 'New material request: {item}' }] },
    { name: 'Late delivery', when: { kind: 'date_passed', table: 'requests', field: 'delivery_date', days_after: 0, unless_step: 'received' },
      do: [{ kind: 'buzz', to: 'Storekeeper', text: '{item} has not arrived' }, { kind: 'draft_email', to_field: 'supplier_email', text: 'Our order of {quantity} {item} due {delivery_date} has not arrived.' }] },
  ],
});
