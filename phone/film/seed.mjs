// The people and the property in the film for the Play Store (film.sh). Nobody here is real.
import { db } from '../../server/db.js';
import '../../server/whereabouts.js';
import { createUser } from '../../server/admin.js';
import { create } from '../../server/properties.js';
import { acceptWorkOrder, createWorkOrder, updateWorkOrder } from '../../server/workOrders.js';

const password = 'made-up-for-the-film-1';
const boss = await createUser({ id: null, role: 'master' }, { name: 'Head Office', email: 'boss@example.com', password });
await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss.id);
const master = { id: boss.id, role: 'master' };
const company = await create('company', { name: 'Example Homes LLC' });
const building = await create('building', { name: 'Pine Hill', city: 'Beaumont', emirate: 'TX', address: '10 Pine Hill Rd', zip: '77701' }, company.id);
const { id: place } = await db.prepare("INSERT INTO prop_places (name) VALUES ('Pine Hill') RETURNING id").get();
await db.prepare('UPDATE prop_buildings SET place_id = ? WHERE id = ?').run(place, building.id);
const unit = await create('unit', { unit_no: '104', type: '2 bed' }, building.id);
const mia = await createUser(master, { name: 'Mia Manager', email: 'mia@example.com', password, works: 'manager', building_ids: [building.id] });
const sam = await createUser(master, { name: 'Sam Fixer', email: 'sam@example.com', password, works: 'maintenance', building_ids: [building.id] });
const job = await createWorkOrder({ unit_id: unit.id, category: 'Appliance', detail: 'Dishwasher leaves water at the bottom' }, mia.id);
await acceptWorkOrder(job.id, sam.id);
await updateWorkOrder(job.id, { status: 'in_progress' }, sam.id); // on a job: the closed app's places are kept at any hour
await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('whereabouts', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify({ on: true, from: 8, to: 17 }));
await db.prepare("DELETE FROM prop_spots WHERE building_id = ?").run(building.id);
await db.prepare("INSERT INTO prop_spots (building_id, name, lat, lng, radius, how, looked_at) VALUES (?, '', 30.0802, -94.1266, 120, 'map', ?)").run(building.id, Math.floor(Date.now() / 1000));
console.log('seeded'); process.exit(0);
