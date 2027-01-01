// An Android phone that is not there, for client/src/lib/phoneApp.js: it answers what the installed app's own parts answer.
// `may`: what is allowed. `yes(what)`: what somebody picks when the phone asks; a phone that was told no for good (`never`)
// asks nothing and answers at once, as Android does.
export function fakePhone({ may = {}, yes = () => true, never = [], build = 14, off = false, reading = 1300 } = {}) {
  const phone = { may: { location: false, backgroundLocation: false, notification: false, ...may }, never, off, asked: [], did: [], yes };
  const state = (k) => (phone.may[k] ? 'granted' : phone.never.includes(k) ? 'denied' : 'prompt');
  const states = () => ({ location: state('location'), backgroundLocation: state('backgroundLocation'), notification: state('notification') });
  const parts = {
    BackgroundGeolocation: {
      checkPermissions: states,
      requestPermissions: async ({ permissions }) => {
        for (const p of permissions) {
          if (phone.may[p] || phone.never.includes(p)) continue;
          phone.asked.push(p);
          await new Promise((r) => { setTimeout(r, reading); });
          if (phone.yes(p)) phone.may[p] = true;
        }
        return states();
      },
      openSettings: () => { phone.did.push('settings'); },
      stop: () => { phone.did.push('stop'); },
    },
    Phone: { begin: () => {}, keep: () => {}, end: () => {}, info: () => ({ build }), ...(build >= 14 ? { place: () => ({ on: !phone.off }), openPlaceSwitch: () => { phone.did.push('switch'); } } : {}) },
    CapacitorCookies: { setCookie: (c) => { phone.did.push(`cookie ${c.key}`); } },
  };
  phone.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    PluginHeaders: Object.entries(parts).map(([name, m]) => ({ name, methods: Object.keys(m).map((n) => ({ name: n })) })),
    // What a build does not know it never answers.
    nativePromise: (part, method, options) => (parts[part]?.[method] ? Promise.resolve().then(() => parts[part][method](options)) : new Promise(() => {})),
    nativeCallback: (part, method, options, heard) => {
      phone.did.push('start');
      if (!phone.may.location) heard(null, { code: 'NOT_AUTHORIZED', message: 'User denied location permission' });
      else if (phone.off) heard(null, { code: 'NOT_AUTHORIZED', message: 'Location services disabled.' });
      else setTimeout(heard, 20, { latitude: 30.08, longitude: -94.1, accuracy: 12 });
    },
  };
  return phone;
}
